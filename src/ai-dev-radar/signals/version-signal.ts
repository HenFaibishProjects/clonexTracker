const HOUR_MILLISECONDS = 3_600_000;
const TOO_EARLY_MILLISECONDS = 48 * HOUR_MILLISECONDS;
const QUICKLY_SUPERSEDED_MILLISECONDS = 24 * HOUR_MILLISECONDS;
const COMPARED_VERSION_COUNT = 5;
const MINIMUM_COMPARED_VERSIONS = 3;
const MINIMUM_ELEVATED_REPORTS = 5;
const ELEVATED_RATIO = 2;

export type VersionSignalCode =
  | 'too_early'
  | 'superseded_quickly'
  | 'elevated_reports'
  | 'no_unusual_signal'
  | 'not_enough_data';

export interface VersionReports {
  readonly version: string;
  readonly publishedAt: Date;
  readonly bugReports: number | null;
  readonly regressionReports: number | null;
}

export interface VersionSignal extends VersionReports {
  readonly code: VersionSignalCode;
}

export function evaluateVersions(newestFirst: readonly VersionReports[], now: Date): VersionSignal[] {
  return newestFirst.map((current, index) => ({
    ...current,
    code: evaluateVersion(current, newestFirst[index - 1] ?? null, newestFirst.slice(index + 1), now),
  }));
}

function evaluateVersion(
  current: VersionReports,
  nextVersion: VersionReports | null,
  earlierVersions: readonly VersionReports[],
  now: Date,
): VersionSignalCode {
  const publishedAt = current.publishedAt.getTime();
  if (now.getTime() - publishedAt < TOO_EARLY_MILLISECONDS) return 'too_early';
  if (nextVersion && nextVersion.publishedAt.getTime() - publishedAt <= QUICKLY_SUPERSEDED_MILLISECONDS) {
    return 'superseded_quickly';
  }

  const earlierReports = earlierVersions.slice(0, COMPARED_VERSION_COUNT)
    .map(({ regressionReports }) => regressionReports)
    .filter((reports): reports is number => reports !== null);
  if (current.regressionReports === null || earlierReports.length < MINIMUM_COMPARED_VERSIONS) return 'not_enough_data';

  const isElevated = current.regressionReports >= MINIMUM_ELEVATED_REPORTS
    && current.regressionReports >= ELEVATED_RATIO * findMedian(earlierReports);
  return isElevated ? 'elevated_reports' : 'no_unusual_signal';
}

function findMedian(values: readonly number[]): number {
  const sorted = [...values].sort((first, second) => first - second);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}
