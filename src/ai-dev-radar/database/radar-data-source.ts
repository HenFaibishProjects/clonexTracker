import { DataSource } from 'typeorm';
import { RadarDatabaseSettings } from '../configuration/radar-configuration';
import { RADAR_ENTITIES } from '../entities';

const MAXIMUM_CONNECTIONS = 3;
const STATEMENT_TIMEOUT_MILLISECONDS = 10_000;
const QUERY_TIMEOUT_MILLISECONDS = 12_000;

export const RADAR_SCHEMA = 'ai_dev_radar';

export function createRadarDataSource(
  settings: RadarDatabaseSettings,
  connectionTimeoutMilliseconds: number,
  onPoolError: (error: unknown) => void,
): DataSource {
  return new DataSource({
    name: 'aiDevRadar',
    type: 'postgres',
    host: settings.host,
    port: settings.port,
    username: settings.username,
    password: settings.password,
    database: settings.database,
    ssl: settings.tls,
    schema: RADAR_SCHEMA,
    applicationName: `ai-dev-radar-${settings.access}`,
    entities: RADAR_ENTITIES,
    synchronize: false,
    migrationsRun: false,
    dropSchema: false,
    logging: false,
    poolSize: MAXIMUM_CONNECTIONS,
    connectTimeoutMS: connectionTimeoutMilliseconds,
    poolErrorHandler: onPoolError,
    extra: {
      statement_timeout: STATEMENT_TIMEOUT_MILLISECONDS,
      query_timeout: QUERY_TIMEOUT_MILLISECONDS,
    },
  });
}
