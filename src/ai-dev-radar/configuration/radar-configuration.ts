import { RadarIntervals, readRadarIntervals } from './radar-intervals';

const DEFAULT_POSTGRES_PORT = 5432;
const POSTGRES_PROTOCOLS = ['postgres:', 'postgresql:'];
const LOOPBACK_HOSTS = ['localhost', '127.0.0.1', '::1'];

export type RadarDatabaseAccess = 'reader' | 'writer';

const DATABASE_URL_VARIABLES: Record<RadarDatabaseAccess, string> = {
  reader: 'AI_RADAR_READER_DATABASE_URL',
  writer: 'AI_RADAR_WRITER_DATABASE_URL',
};

export interface RadarTlsSettings {
  readonly host: string;
  readonly rejectUnauthorized: true;
  readonly ca?: string;
}

export interface RadarDatabaseSettings {
  readonly access: RadarDatabaseAccess;
  readonly host: string;
  readonly port: number;
  readonly username: string;
  readonly password: string;
  readonly database: string;
  readonly tls: RadarTlsSettings | false;
}

export type RadarConfiguration =
  | { readonly status: 'disabled' }
  | { readonly status: 'invalid'; readonly problems: readonly string[] }
  | { readonly status: 'ready'; readonly database: RadarDatabaseSettings; readonly intervals: RadarIntervals };

export function readRadarConfiguration(
  environment: NodeJS.ProcessEnv,
  access: RadarDatabaseAccess,
): RadarConfiguration {
  const enabled = environment.AI_RADAR_ENABLED?.trim() ?? '';
  if (enabled === '' || enabled === 'false') return { status: 'disabled' };
  if (enabled !== 'true') return { status: 'invalid', problems: ['AI_RADAR_ENABLED must be true or false.'] };

  const problems: string[] = [];
  const intervals = readRadarIntervals(environment, problems);
  const database = readDatabaseSettings(environment, access, problems);
  if (database === null || problems.length > 0) return { status: 'invalid', problems };
  return { status: 'ready', database, intervals };
}

function readDatabaseSettings(
  environment: NodeJS.ProcessEnv,
  access: RadarDatabaseAccess,
  problems: string[],
): RadarDatabaseSettings | null {
  const variable = DATABASE_URL_VARIABLES[access];
  const value = environment[variable]?.trim();
  if (!value) {
    problems.push(`${variable} is required.`);
    return null;
  }

  const url = parseDatabaseUrl(value);
  if (url === null) {
    problems.push(`${variable} must be a PostgreSQL URL with a host, user, password and database, and no parameters.`);
    return null;
  }
  if (url.username === environment.DB_USERNAME) {
    problems.push(`${variable} must not use the main application database user.`);
    return null;
  }
  return { ...url, access, tls: readTlsSettings(environment, url.host) };
}

function parseDatabaseUrl(value: string): Omit<RadarDatabaseSettings, 'access' | 'tls'> | null {
  try {
    const url = new URL(value);
    const settings = {
      host: url.hostname.replace(/^\[|\]$/g, ''),
      port: url.port ? Number(url.port) : DEFAULT_POSTGRES_PORT,
      username: decodeURIComponent(url.username),
      password: decodeURIComponent(url.password),
      database: decodeURIComponent(url.pathname.slice(1)),
    };
    const isComplete = settings.host && settings.username && settings.password && settings.database;
    return POSTGRES_PROTOCOLS.includes(url.protocol) && isComplete && !url.search && !url.hash ? settings : null;
  } catch {
    return null;
  }
}

function readTlsSettings(environment: NodeJS.ProcessEnv, host: string): RadarTlsSettings | false {
  const certificateAuthority = environment.AI_RADAR_DATABASE_CA_CERTIFICATE?.replace(/\\n/g, '\n').trim();
  if (certificateAuthority) return { host, rejectUnauthorized: true, ca: certificateAuthority };
  return LOOPBACK_HOSTS.includes(host) ? false : { host, rejectUnauthorized: true };
}
