const MINIMUM_INTERVAL_MINUTES = 5;
const MAXIMUM_INTERVAL_MINUTES = 10_080;

const INTERVAL_DEFINITIONS = {
  releases: { variable: 'AI_RADAR_RELEASES_INTERVAL_MINUTES', defaultMinutes: 30 },
  newIssues: { variable: 'AI_RADAR_NEW_ISSUES_INTERVAL_MINUTES', defaultMinutes: 60 },
  issueUpdates: { variable: 'AI_RADAR_ISSUE_UPDATES_INTERVAL_MINUTES', defaultMinutes: 60 },
  serviceStatus: { variable: 'AI_RADAR_SERVICE_STATUS_INTERVAL_MINUTES', defaultMinutes: 10 },
  changelogs: { variable: 'AI_RADAR_CHANGELOGS_INTERVAL_MINUTES', defaultMinutes: 60 },
  reconciliation: { variable: 'AI_RADAR_RECONCILIATION_INTERVAL_MINUTES', defaultMinutes: 1_440 },
} as const;

export type RadarJob = keyof typeof INTERVAL_DEFINITIONS;
export type RadarIntervals = Readonly<Record<RadarJob, number>>;

export function readRadarIntervals(environment: NodeJS.ProcessEnv, problems: string[]): RadarIntervals {
  const readMinutes = (job: RadarJob): number => {
    const { variable, defaultMinutes } = INTERVAL_DEFINITIONS[job];
    const value = environment[variable]?.trim();
    if (!value) return defaultMinutes;

    const minutes = Number(value);
    if (!Number.isInteger(minutes) || minutes < MINIMUM_INTERVAL_MINUTES || minutes > MAXIMUM_INTERVAL_MINUTES) {
      problems.push(`${variable} must be a whole number from ${MINIMUM_INTERVAL_MINUTES} to ${MAXIMUM_INTERVAL_MINUTES}.`);
      return defaultMinutes;
    }
    return minutes;
  };

  return {
    releases: readMinutes('releases'),
    newIssues: readMinutes('newIssues'),
    issueUpdates: readMinutes('issueUpdates'),
    serviceStatus: readMinutes('serviceStatus'),
    changelogs: readMinutes('changelogs'),
    reconciliation: readMinutes('reconciliation'),
  };
}
