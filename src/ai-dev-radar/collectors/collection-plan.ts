import {
  INITIAL_RELEASES_MILLISECONDS, ISSUE_OVERLAP_MILLISECONDS, RECONCILED_ISSUES_MILLISECONDS,
  RECONCILED_RELEASES_MILLISECONDS, RELEASE_OVERLAP_MILLISECONDS,
} from '../configuration/collection-windows';
import {
  findEnabledSources, GithubIssuesSource, GithubReleasesSource, RadarSource, RadarTool,
} from '../configuration/provider-registry';
import { RadarIntervals } from '../configuration/radar-intervals';
import { RadarHttpClient } from '../http/radar-http-client';
import { ChangelogCollector } from './changelog.collector';
import { GithubIssueHistoryCollector } from './github-issue-history.collector';
import { GithubIssueUpdatesCollector } from './github-issue-updates.collector';
import { GithubReleasesCollector } from './github-releases.collector';
import { NpmTagsCollector } from './npm-tags.collector';
import { RetentionCollector } from './retention.collector';
import { ServiceStatusCollector } from './service-status.collector';
import { SourceJobDefinition } from './source-job';
import { VersionSignalsCollector } from './version-signals.collector';

export const MAINTENANCE_TOOL_ID = '_maintenance';

const SOURCE_TYPE_ORDER = [
  'service_status', 'github_releases', 'npm_tags', 'rss_changelog', 'github_issues', 'retention',
  'github_releases_initial', 'github_issues_initial', 'github_releases_reconcile', 'github_issues_reconcile',
  'version_signals',
];

export function createCollectionPlan(
  tools: readonly RadarTool[],
  intervals: RadarIntervals,
  http: RadarHttpClient,
): SourceJobDefinition[] {
  const retention: SourceJobDefinition = {
    toolId: MAINTENANCE_TOOL_ID,
    job: 'reconciliation',
    sourceType: 'retention',
    intervalMinutes: intervals.reconciliation,
    requiredSourceTypes: [],
    collector: new RetentionCollector(),
  };
  const sourceJobs = tools.flatMap((tool) => [
    ...findEnabledSources(tool).flatMap((source) => planSource(tool.id, source, intervals, http)),
    ...planSignals(tool, intervals),
  ]);
  const position = (definition: SourceJobDefinition): number => SOURCE_TYPE_ORDER.indexOf(definition.sourceType);
  return [...sourceJobs, retention].sort((first, second) => position(first) - position(second));
}

export function usesGithub(definition: SourceJobDefinition): boolean {
  return definition.sourceType.startsWith('github_');
}

function planSignals(tool: RadarTool, intervals: RadarIntervals): SourceJobDefinition[] {
  const releases = tool.sources.find((source) => source.type === 'github_releases');
  const issues = tool.sources.find((source) => source.type === 'github_issues');
  if (!releases) return [];
  return [{
    toolId: tool.id,
    job: 'releases',
    sourceType: 'version_signals',
    intervalMinutes: intervals.releases,
    requiredSourceTypes: ['github_releases'],
    collector: new VersionSignalsCollector(releases.repository, issues?.rules ?? null),
  }];
}

function planSource(
  toolId: string,
  source: RadarSource,
  intervals: RadarIntervals,
  http: RadarHttpClient,
): SourceJobDefinition[] {
  const base = { toolId, sourceType: source.type, requiredSourceTypes: [] };
  switch (source.type) {
    case 'github_releases':
      return planReleases(toolId, source, intervals, http);
    case 'github_issues':
      return planIssues(toolId, source, intervals, http);
    case 'npm_tags':
      return [{
        ...base, job: 'releases', intervalMinutes: intervals.releases, collector: new NpmTagsCollector(http, source),
      }];
    case 'rss_changelog':
      return [{
        ...base, job: 'changelogs', intervalMinutes: intervals.changelogs, collector: new ChangelogCollector(http, source),
      }];
    case 'service_status':
      return [{
        ...base,
        job: 'serviceStatus',
        intervalMinutes: intervals.serviceStatus,
        collector: new ServiceStatusCollector(http, source),
      }];
  }
}

function planReleases(
  toolId: string,
  source: GithubReleasesSource,
  intervals: RadarIntervals,
  http: RadarHttpClient,
): SourceJobDefinition[] {
  return [
    {
      toolId,
      job: 'releases',
      sourceType: 'github_releases',
      intervalMinutes: intervals.releases,
      requiredSourceTypes: [],
      collector: new GithubReleasesCollector(http, source, {
        milliseconds: RELEASE_OVERLAP_MILLISECONDS, startsAtCursor: true, isOptional: false,
      }),
    },
    {
      toolId,
      job: 'releases',
      sourceType: 'github_releases_initial',
      intervalMinutes: 'once',
      requiredSourceTypes: ['github_releases'],
      collector: new GithubReleasesCollector(http, source, {
        milliseconds: INITIAL_RELEASES_MILLISECONDS, startsAtCursor: false, isOptional: true,
      }),
    },
    {
      toolId,
      job: 'reconciliation',
      sourceType: 'github_releases_reconcile',
      intervalMinutes: intervals.reconciliation,
      requiredSourceTypes: ['github_releases_initial'],
      collector: new GithubReleasesCollector(http, source, {
        milliseconds: RECONCILED_RELEASES_MILLISECONDS, startsAtCursor: false, isOptional: true,
      }),
    },
  ];
}

function planIssues(
  toolId: string,
  source: GithubIssuesSource,
  intervals: RadarIntervals,
  http: RadarHttpClient,
): SourceJobDefinition[] {
  return [
    {
      toolId,
      job: 'issueUpdates',
      sourceType: 'github_issues',
      intervalMinutes: Math.min(intervals.newIssues, intervals.issueUpdates),
      requiredSourceTypes: [],
      collector: new GithubIssueUpdatesCollector(http, source, {
        firstWindowMilliseconds: 0,
        overlapMilliseconds: ISSUE_OVERLAP_MILLISECONDS,
        keepsCursor: true,
        isOptional: false,
      }),
    },
    {
      toolId,
      job: 'newIssues',
      sourceType: 'github_issues_initial',
      intervalMinutes: 'once',
      requiredSourceTypes: ['github_issues', 'github_releases_initial'],
      collector: new GithubIssueHistoryCollector(http, source),
    },
    {
      toolId,
      job: 'reconciliation',
      sourceType: 'github_issues_reconcile',
      intervalMinutes: intervals.reconciliation,
      requiredSourceTypes: ['github_issues_initial'],
      collector: new GithubIssueUpdatesCollector(http, source, {
        firstWindowMilliseconds: RECONCILED_ISSUES_MILLISECONDS,
        overlapMilliseconds: 0,
        keepsCursor: false,
        isOptional: true,
      }),
    },
  ];
}
