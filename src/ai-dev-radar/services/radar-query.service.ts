import { Inject, Injectable, Logger } from '@nestjs/common';
import { RADAR_CONFIGURATION } from '../configuration/radar-configuration-token';
import { RadarConfiguration } from '../configuration/radar-configuration';
import {
  describeCoverage, findEnabledSources, findEnabledTools, RadarSource, RadarTool,
} from '../configuration/provider-registry';
import { RadarIntervals, RadarJob } from '../configuration/radar-intervals';
import { RadarDatabase } from '../database/radar-database';
import {
  RadarComparisonRequest, RadarIssuesRequest, RadarReleasesRequest, RadarTimelineRequest,
} from '../dto/radar-query.request';
import {
  RadarComparisonResponse, RadarIssuesResponse, RadarOverviewResponse, RadarPageResponse, RadarReleaseResponse,
  RadarSourceResponse, RadarTimelineEntryResponse, RadarToolResponse,
} from '../dto/radar.response';
import { RadarApiException } from '../exceptions/radar-api.exception';
import { PageCursorMapper, PagePosition } from '../mappers/page-cursor.mapper';
import {
  IssueResponseMapper, ReleaseResponseMapper, ServiceStatusResponseMapper, TimelineEntryResponseMapper,
} from '../mappers/radar-response.mapper';
import { describeFailure } from '../radar-logger';
import { OpenStatusRow, RadarReadRepository, ReleaseRow, SourceStateRow } from '../repositories/radar-read.repository';

const MINUTE_MILLISECONDS = 60_000;
const STALE_INTERVAL_COUNT = 2;
const MAXIMUM_COMPARISON_ITEMS = 100;

const JOBS_BY_SOURCE_TYPE: Readonly<Record<RadarSource['type'], readonly RadarJob[]>> = {
  github_releases: ['releases'],
  npm_tags: ['releases'],
  github_issues: ['newIssues', 'issueUpdates'],
  rss_changelog: ['changelogs'],
  service_status: ['serviceStatus'],
};

interface OverviewData {
  readonly releases: readonly ReleaseRow[];
  readonly channels: ReadonlyMap<string, Record<string, string>>;
  readonly statuses: ReadonlyMap<string, OpenStatusRow>;
  readonly states: readonly SourceStateRow[];
}

@Injectable()
export class RadarQueryService {
  private readonly logger = new Logger('AiDevRadar');
  private readonly cursors = new PageCursorMapper();
  private readonly releaseMapper = new ReleaseResponseMapper();
  private readonly issueMapper = new IssueResponseMapper();
  private readonly timelineMapper = new TimelineEntryResponseMapper();
  private readonly statusMapper = new ServiceStatusResponseMapper();

  constructor(
    private readonly database: RadarDatabase,
    @Inject(RADAR_CONFIGURATION) private readonly configuration: RadarConfiguration,
  ) {}

  async getOverview(): Promise<RadarOverviewResponse> {
    const data = await this.read(async (repository): Promise<OverviewData> => {
      const [releases, channelRows, statusRows, states] = await Promise.all([
        repository.findLatestReleases(), repository.findChannels(), repository.findOpenStatuses(), repository.findSourceStates(),
      ]);
      const channels = new Map<string, Record<string, string>>();
      for (const { toolId, channel, version } of channelRows) {
        channels.set(toolId, { ...channels.get(toolId), [channel]: version });
      }
      return { releases, channels, statuses: new Map(statusRows.map((row) => [row.toolId, row])), states };
    });
    if (!data.states.some(({ lastSuccessAt }) => lastSuccessAt !== null)) {
      throw new RadarApiException('RADAR_UNAVAILABLE', 'AI Dev Radar has no data yet.');
    }
    return { tools: findEnabledTools().map((tool) => this.describeTool(tool, data)) };
  }

  async getTimeline(request: RadarTimelineRequest): Promise<RadarPageResponse<RadarTimelineEntryResponse>> {
    const tools = request.tool === undefined ? findEnabledTools() : [this.findTool(request.tool)];
    const after = this.cursors.parse(request.cursor, 'timeline');
    const releaseTools = request.type === 'service_status' ? [] : tools;
    const statusTools = request.type === 'release' ? [] : tools
      .filter((tool) => describeCoverage(tool).serviceStatus === 'official');
    const rows = await this.read((repository) => repository.findTimeline({
      releaseToolIds: releaseTools.map(({ id }) => id),
      statusToolIds: statusTools.map(({ id }) => id),
      includesPrereleases: request.includePrerelease === 'true',
    }, after, request.limit + 1));
    return this.createPage(
      rows, request.limit, (row) => this.timelineMapper.convert(row, this.findTool(row.toolId)),
      ({ occurredAt, identifier }) => ({ occurredAt: occurredAt.toISOString(), identifier }),
    );
  }

  async getReleases(toolId: string, request: RadarReleasesRequest): Promise<RadarPageResponse<RadarReleaseResponse>> {
    const tool = this.findTool(toolId);
    const after = this.cursors.parse(request.cursor, 'numeric');
    const includesPrereleases = request.includePrerelease === 'true';
    const rows = await this.read((repository) =>
      repository.findReleases(tool.id, includesPrereleases, after, request.limit + 1));
    return this.createPage(
      rows, request.limit, (row) => this.releaseMapper.convert(row),
      ({ publishedAt, id }) => ({ occurredAt: publishedAt.toISOString(), identifier: id }),
    );
  }

  async getIssues(toolId: string, request: RadarIssuesRequest): Promise<RadarIssuesResponse> {
    const tool = this.findTool(toolId);
    const coverage = describeCoverage(tool).issues;
    const after = this.cursors.parse(request.cursor, 'numeric');
    const rows = await this.read((repository) => repository.findIssues(tool.id, {
      kind: request.kind ?? null,
      evidenceLevel: request.evidenceLevel ?? null,
      version: request.version ?? null,
      state: request.state ?? null,
    }, after, request.limit + 1));
    const page = this.createPage(
      rows, request.limit, (row) => this.issueMapper.convert(row),
      ({ updatedAt, id }) => ({ occurredAt: updatedAt.toISOString(), identifier: id }),
    );
    return { ...page, coverage };
  }

  async compare(toolId: string, { from, to }: RadarComparisonRequest): Promise<RadarComparisonResponse> {
    const tool = this.findTool(toolId);
    const coverage = describeCoverage(tool);
    if (coverage.releases !== 'versioned') {
      throw new RadarApiException('COMPARISON_NOT_SUPPORTED', 'This tool does not publish versions that can be compared.');
    }
    return this.read(async (repository): Promise<RadarComparisonResponse> => {
      const versions = await repository.findVersions(tool.id, [from, to]);
      const fromRelease = versions.find(({ version }) => version === from);
      const toRelease = versions.find(({ version }) => version === to);
      if (!fromRelease || !toRelease) throw new RadarApiException('VERSION_NOT_FOUND', 'A requested version is not known.');
      if (fromRelease.publishedAt >= toRelease.publishedAt) {
        throw new RadarApiException('INVALID_REQUEST', 'The "from" version must be older than the "to" version.');
      }

      const { publishedAt: after } = fromRelease;
      const { publishedAt: until } = toRelease;
      const [newerReleases, fixes] = await Promise.all([
        repository.findStableReleasesBetween(tool.id, after, until, MAXIMUM_COMPARISON_ITEMS),
        repository.findFixesBetween(tool.id, after, until, MAXIMUM_COMPARISON_ITEMS),
      ]);
      const areIssuesAvailable = coverage.issues === 'public_tracker';
      return {
        from: this.releaseMapper.convert(fromRelease),
        to: this.releaseMapper.convert(toRelease),
        newerStableReleases: newerReleases.map((release) => this.releaseMapper.convert(release)),
        referencedFixes: areIssuesAvailable ? fixes.map((issue) => this.issueMapper.convert(issue)) : null,
      };
    });
  }

  private describeTool(tool: RadarTool, data: OverviewData): RadarToolResponse {
    const coverage = describeCoverage(tool);
    const latest = data.releases.find(({ toolId, version }) =>
      toolId === tool.id && (version !== null) === (coverage.releases === 'versioned'));
    const states = new Map(data.states.filter(({ toolId }) => toolId === tool.id).map((state) => [state.sourceType, state]));
    const sources = findEnabledSources(tool);
    const statusSource = sources.find((source) => source.type === 'service_status');
    const status = data.statuses.get(tool.id);
    return {
      id: tool.id,
      name: tool.name,
      notice: tool.notice,
      coverage,
      latestRelease: latest ? this.describeLatestRelease(latest) : null,
      channels: data.channels.get(tool.id) ?? {},
      signal: (latest && this.releaseMapper.convertSignal(latest))
        ?? { code: 'not_enough_data', bugReports: null, regressionReports: null, evaluatedOn: null },
      serviceStatus: statusSource && status
        ? this.statusMapper.convert(status, statusSource, states.get('service_status')?.lastSuccessAt ?? null) : null,
      sources: sources.map((source) => this.describeSource(source, states.get(source.type))),
    };
  }

  private describeLatestRelease(release: ReleaseRow): Omit<RadarReleaseResponse, 'signal'> {
    const { signal, ...latestRelease } = this.releaseMapper.convert(release);
    return latestRelease;
  }

  private describeSource(source: RadarSource, state: SourceStateRow | undefined): RadarSourceResponse {
    const lastSuccessAt = state?.lastSuccessAt ?? null;
    const intervals = this.readIntervals();
    const intervalMinutes = Math.min(...JOBS_BY_SOURCE_TYPE[source.type].map((job) => intervals[job]));
    const oldestCurrentSuccess = Date.now() - STALE_INTERVAL_COUNT * intervalMinutes * MINUTE_MILLISECONDS;
    const failureReason = state && state.consecutiveFailures > 0 ? 'failing' : null;
    return {
      type: source.type,
      lastSuccessAt: lastSuccessAt?.toISOString() ?? null,
      isStale: lastSuccessAt === null || lastSuccessAt.getTime() < oldestCurrentSuccess,
      reason: failureReason ?? (lastSuccessAt === null ? 'never_collected' : null),
    };
  }

  private readIntervals(): RadarIntervals {
    if (this.configuration.status !== 'ready') throw this.createUnavailableException();
    return this.configuration.intervals;
  }

  private findTool(toolId: string): RadarTool {
    const tool = findEnabledTools().find(({ id }) => id === toolId);
    if (!tool) throw new RadarApiException('TOOL_NOT_FOUND', 'The requested tool is not known.');
    return tool;
  }

  private createPage<Row, Item>(
    rows: readonly Row[],
    limit: number,
    convert: (row: Row) => Item,
    findPosition: (row: Row) => PagePosition,
  ): RadarPageResponse<Item> {
    const pageRows = rows.slice(0, limit);
    const lastRow = pageRows.at(-1);
    const nextCursor = rows.length > limit && lastRow ? this.cursors.convert(findPosition(lastRow)) : null;
    return { items: pageRows.map(convert), nextCursor };
  }

  private async read<Result>(query: (repository: RadarReadRepository) => Promise<Result>): Promise<Result> {
    const dataSource = this.database.getDataSource();
    if (dataSource === null) throw this.createUnavailableException();
    try {
      return await query(new RadarReadRepository(dataSource));
    } catch (error) {
      if (error instanceof RadarApiException) throw error;
      this.logger.warn(`AI Dev Radar query failed (${describeFailure(error)}).`);
      throw this.createUnavailableException(error);
    }
  }

  private createUnavailableException(cause?: unknown): RadarApiException {
    return new RadarApiException('RADAR_UNAVAILABLE', 'AI Dev Radar is not available.', cause);
  }
}
