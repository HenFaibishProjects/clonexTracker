import { DataSource } from 'typeorm';
import { PagePosition } from '../mappers/page-cursor.mapper';

export interface ReleaseRow {
  readonly id: string;
  readonly toolId: string;
  readonly version: string | null;
  readonly title: string;
  readonly isPrerelease: boolean;
  readonly publishedAt: Date;
  readonly sourceUrl: string;
  readonly signal: string | null;
  readonly bugReports: number | null;
  readonly regressionReports: number | null;
  readonly evaluatedOn: string | null;
}

export interface IssueRow {
  readonly id: string;
  readonly number: number;
  readonly title: string;
  readonly sourceUrl: string;
  readonly state: string;
  readonly kind: string;
  readonly classificationRule: string;
  readonly evidenceLevel: string;
  readonly evidenceRule: string;
  readonly isDuplicate: boolean;
  readonly affectedVersion: string | null;
  readonly lastWorkingVersion: string | null;
  readonly fixedInVersion: string | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
  readonly closedAt: Date | null;
}

export interface TimelineRow {
  readonly identifier: string;
  readonly type: 'release' | 'service_status';
  readonly toolId: string;
  readonly occurredAt: Date;
  readonly endedAt: Date | null;
  readonly version: string | null;
  readonly isPrerelease: boolean | null;
  readonly status: string | null;
  readonly title: string;
  readonly sourceUrl: string | null;
}

export interface ChannelRow {
  readonly toolId: string;
  readonly channel: string;
  readonly version: string;
}

export interface OpenStatusRow {
  readonly toolId: string;
  readonly status: string;
  readonly description: string;
}

export interface SourceStateRow {
  readonly toolId: string;
  readonly sourceType: string;
  readonly lastSuccessAt: Date | null;
  readonly consecutiveFailures: number;
}

export interface IssueFilter {
  readonly kind: string | null;
  readonly evidenceLevel: string | null;
  readonly version: string | null;
  readonly state: string | null;
}

export interface TimelineFilter {
  readonly releaseToolIds: readonly string[];
  readonly statusToolIds: readonly string[];
  readonly includesPrereleases: boolean;
}

const RELEASE_COLUMNS = `
  release.id, release.tool_id AS "toolId", release.version, release.title, release.is_prerelease AS "isPrerelease",
  release.published_at AS "publishedAt", release.source_url AS "sourceUrl", latest.signal,
  latest.bug_reports AS "bugReports", latest.regression_reports AS "regressionReports", latest.day::text AS "evaluatedOn"`;

const LATEST_SIGNAL_JOIN = `
  LEFT JOIN LATERAL (
    SELECT signal, bug_reports, regression_reports, day FROM ai_dev_radar.daily_signals
    WHERE tool_id = release.tool_id AND version = release.version ORDER BY day DESC LIMIT 1
  ) AS latest ON NOT release.is_prerelease`;

const ISSUE_COLUMNS = `
  id, issue_number AS number, title, source_url AS "sourceUrl", state, kind, classification_rule AS "classificationRule",
  evidence_level AS "evidenceLevel", evidence_rule AS "evidenceRule", is_duplicate AS "isDuplicate",
  affected_version AS "affectedVersion", last_working_version AS "lastWorkingVersion",
  fixed_in_version AS "fixedInVersion", created_at AS "createdAt", updated_at AS "updatedAt", closed_at AS "closedAt"`;

const STABLE_VERSION_ORDER = `CASE WHEN NOT is_prerelease THEN string_to_array(version, '.')::bigint[] END`;

export class RadarReadRepository {
  constructor(private readonly dataSource: DataSource) {}

  findLatestReleases(): Promise<ReleaseRow[]> {
    return this.dataSource.query(
      `SELECT ${RELEASE_COLUMNS}
       FROM (
         SELECT DISTINCT ON (tool_id, version IS NULL) * FROM ai_dev_radar.releases WHERE NOT is_prerelease
         ORDER BY tool_id, version IS NULL, ${STABLE_VERSION_ORDER} DESC NULLS LAST, published_at DESC, id DESC
       ) AS release ${LATEST_SIGNAL_JOIN}`,
    );
  }

  findChannels(): Promise<ChannelRow[]> {
    return this.dataSource.query(
      `SELECT DISTINCT ON (tool_id, channel) tool_id AS "toolId", channel, version
       FROM ai_dev_radar.channel_changes ORDER BY tool_id, channel, observed_at DESC`,
    );
  }

  findOpenStatuses(): Promise<OpenStatusRow[]> {
    return this.dataSource.query(
      `SELECT tool_id AS "toolId", status, description FROM ai_dev_radar.service_status_changes WHERE ended_at IS NULL`,
    );
  }

  findSourceStates(): Promise<SourceStateRow[]> {
    return this.dataSource.query(
      `SELECT tool_id AS "toolId", source_type AS "sourceType", last_success_at AS "lastSuccessAt",
              consecutive_failures AS "consecutiveFailures"
       FROM ai_dev_radar.source_state`,
    );
  }

  findReleases(
    toolId: string,
    includesPrereleases: boolean,
    after: PagePosition | null,
    limit: number,
  ): Promise<ReleaseRow[]> {
    return this.dataSource.query(
      `SELECT ${RELEASE_COLUMNS} FROM ai_dev_radar.releases release ${LATEST_SIGNAL_JOIN}
       WHERE release.tool_id = $1 AND ($2 OR NOT release.is_prerelease)
         AND ($3::timestamptz IS NULL OR (release.published_at, release.id) < ($3::timestamptz, $4::bigint))
       ORDER BY release.published_at DESC, release.id DESC LIMIT $5`,
      [toolId, includesPrereleases, after?.occurredAt ?? null, after?.identifier ?? null, limit],
    );
  }

  findVersions(toolId: string, versions: readonly string[]): Promise<ReleaseRow[]> {
    return this.dataSource.query(
      `SELECT ${RELEASE_COLUMNS} FROM ai_dev_radar.releases release ${LATEST_SIGNAL_JOIN}
       WHERE release.tool_id = $1 AND release.version = ANY($2)`,
      [toolId, versions],
    );
  }

  findStableReleasesBetween(toolId: string, after: Date, until: Date, limit: number): Promise<ReleaseRow[]> {
    return this.dataSource.query(
      `SELECT ${RELEASE_COLUMNS} FROM ai_dev_radar.releases release ${LATEST_SIGNAL_JOIN}
       WHERE release.tool_id = $1 AND NOT release.is_prerelease AND release.version IS NOT NULL
         AND release.published_at > $2 AND release.published_at <= $3
       ORDER BY release.published_at DESC, release.id DESC LIMIT $4`,
      [toolId, after, until, limit],
    );
  }

  findFixesBetween(toolId: string, after: Date, until: Date, limit: number): Promise<IssueRow[]> {
    return this.dataSource.query(
      `SELECT ${ISSUE_COLUMNS} FROM ai_dev_radar.issues
       WHERE tool_id = $1 AND fixed_in_version IN (
         SELECT version FROM ai_dev_radar.releases
         WHERE tool_id = $1 AND version IS NOT NULL AND published_at > $2 AND published_at <= $3)
       ORDER BY updated_at DESC, id DESC LIMIT $4`,
      [toolId, after, until, limit],
    );
  }

  findIssues(toolId: string, filter: IssueFilter, after: PagePosition | null, limit: number): Promise<IssueRow[]> {
    return this.dataSource.query(
      `SELECT ${ISSUE_COLUMNS} FROM ai_dev_radar.issues
       WHERE tool_id = $1 AND ($2::text IS NULL OR kind = $2) AND ($3::text IS NULL OR evidence_level = $3)
         AND ($4::text IS NULL OR affected_version = $4) AND ($5::text IS NULL OR state = $5)
         AND ($6::timestamptz IS NULL OR (updated_at, id) < ($6::timestamptz, $7::bigint))
       ORDER BY updated_at DESC, id DESC LIMIT $8`,
      [toolId, filter.kind, filter.evidenceLevel, filter.version, filter.state,
        after?.occurredAt ?? null, after?.identifier ?? null, limit],
    );
  }

  findTimeline(filter: TimelineFilter, after: PagePosition | null, limit: number): Promise<TimelineRow[]> {
    return this.dataSource.query(
      `SELECT * FROM (
         (SELECT 'release:' || id AS identifier, 'release' AS type, tool_id AS "toolId", published_at AS "occurredAt",
                 NULL::timestamptz AS "endedAt", version, is_prerelease AS "isPrerelease", NULL AS status, title,
                 source_url AS "sourceUrl"
          FROM ai_dev_radar.releases
          WHERE tool_id = ANY($1) AND ($3 OR NOT is_prerelease)
            AND ($4::timestamptz IS NULL OR (published_at, ('release:' || id) COLLATE "C") < ($4::timestamptz, $5::text))
          ORDER BY published_at DESC, ('release:' || id) COLLATE "C" DESC LIMIT $6)
         UNION ALL
         (SELECT 'service_status:' || tool_id, 'service_status', tool_id, started_at, ended_at, NULL, NULL, status,
                 description, NULL
          FROM ai_dev_radar.service_status_changes
          WHERE tool_id = ANY($2) AND status <> 'operational'
            AND ($4::timestamptz IS NULL
              OR (started_at, ('service_status:' || tool_id) COLLATE "C") < ($4::timestamptz, $5::text))
          ORDER BY started_at DESC, ('service_status:' || tool_id) COLLATE "C" DESC LIMIT $6)
       ) AS entries
       ORDER BY "occurredAt" DESC, identifier COLLATE "C" DESC LIMIT $6`,
      [filter.releaseToolIds, filter.statusToolIds, filter.includesPrereleases,
        after?.occurredAt ?? null, after?.identifier ?? null, limit],
    );
  }
}
