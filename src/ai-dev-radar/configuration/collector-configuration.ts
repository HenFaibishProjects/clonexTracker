import { RadarDatabaseSettings, readRadarConfiguration } from './radar-configuration';
import { RadarIntervals } from './radar-intervals';

const GITHUB_TOKEN_PATTERN = /^[A-Za-z0-9_]{20,255}$/;

export type GithubAccess =
  | { readonly status: 'token'; readonly token: string }
  | { readonly status: 'unauthenticated' }
  | { readonly status: 'missing' };

export type CollectorConfiguration =
  | { readonly status: 'disabled' }
  | { readonly status: 'invalid'; readonly problems: readonly string[] }
  | {
    readonly status: 'ready';
    readonly database: RadarDatabaseSettings;
    readonly intervals: RadarIntervals;
    readonly github: GithubAccess;
  };

export function readCollectorConfiguration(environment: NodeJS.ProcessEnv): CollectorConfiguration {
  const configuration = readRadarConfiguration(environment, 'writer');
  if (configuration.status === 'disabled') return configuration;

  const problems = configuration.status === 'invalid' ? [...configuration.problems] : [];
  const github = readGithubAccess(environment, problems);
  if (configuration.status === 'invalid' || problems.length > 0) return { status: 'invalid', problems };
  return { ...configuration, github };
}

function readGithubAccess(environment: NodeJS.ProcessEnv, problems: string[]): GithubAccess {
  const token = environment.AI_RADAR_GITHUB_TOKEN?.trim();
  if (token) {
    if (!GITHUB_TOKEN_PATTERN.test(token)) problems.push('AI_RADAR_GITHUB_TOKEN has an unexpected format.');
    return { status: 'token', token };
  }

  const allowsUnauthenticated = environment.AI_RADAR_GITHUB_ALLOW_UNAUTHENTICATED?.trim() ?? '';
  if (!['', 'true', 'false'].includes(allowsUnauthenticated)) {
    problems.push('AI_RADAR_GITHUB_ALLOW_UNAUTHENTICATED must be true or false.');
  }
  return { status: allowsUnauthenticated === 'true' ? 'unauthenticated' : 'missing' };
}
