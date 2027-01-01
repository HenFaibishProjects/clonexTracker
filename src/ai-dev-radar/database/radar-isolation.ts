import { DataSource } from 'typeorm';
import { RadarDatabaseAccess } from '../configuration/radar-configuration';

export type RadarRejectionCode = 'ROLE_NOT_ISOLATED' | 'READER_CAN_WRITE' | 'SCHEMA_MISSING';

export class RadarDatabaseRejectedError extends Error {
  constructor(readonly code: RadarRejectionCode) {
    super(`The Radar database connection was rejected: ${code}.`);
  }
}

interface IsolationReport {
  readonly has_elevated_role: boolean;
  readonly has_foreign_access: boolean;
  readonly has_radar_write_access: boolean;
  readonly has_radar_schema: boolean;
}

const ISOLATION_QUERY = `
  WITH relations AS (
    SELECT relation.oid, namespace.nspname AS schema_name,
           has_schema_privilege(namespace.oid, 'USAGE') AS can_use_schema,
           has_any_column_privilege(relation.oid, 'SELECT') AS can_read,
           has_any_column_privilege(relation.oid, 'INSERT, UPDATE')
             OR has_table_privilege(relation.oid, 'DELETE, TRUNCATE') AS can_write
    FROM pg_class relation
    JOIN pg_namespace namespace ON namespace.oid = relation.relnamespace
    WHERE relation.relkind IN ('r', 'p', 'v', 'm', 'f')
      AND namespace.nspname NOT IN ('pg_catalog', 'information_schema')
      AND namespace.nspname NOT LIKE 'pg\\_%'
      AND NOT EXISTS (
        SELECT 1 FROM pg_depend dependency
        WHERE dependency.classid = 'pg_class'::regclass
          AND dependency.objid = relation.oid AND dependency.deptype = 'e'
      )
  )
  SELECT
    (SELECT rolsuper OR rolcreaterole OR rolcreatedb OR rolreplication OR rolbypassrls
       FROM pg_roles WHERE rolname = current_user)
      OR EXISTS (
        SELECT 1 FROM pg_auth_members membership
        JOIN pg_roles member ON member.oid = membership.member
        WHERE member.rolname = current_user
      ) AS has_elevated_role,
    EXISTS (
      SELECT 1 FROM relations
      WHERE schema_name <> 'ai_dev_radar' AND can_use_schema AND (can_read OR can_write)
    ) AS has_foreign_access,
    EXISTS (SELECT 1 FROM relations WHERE schema_name = 'ai_dev_radar' AND can_write) AS has_radar_write_access,
    EXISTS (SELECT 1 FROM relations WHERE schema_name = 'ai_dev_radar') AS has_radar_schema
`;

export async function assertRadarIsolation(dataSource: DataSource, access: RadarDatabaseAccess): Promise<void> {
  const [report]: IsolationReport[] = await dataSource.query(ISOLATION_QUERY);
  if (report.has_elevated_role || report.has_foreign_access) throw new RadarDatabaseRejectedError('ROLE_NOT_ISOLATED');
  if (!report.has_radar_schema) throw new RadarDatabaseRejectedError('SCHEMA_MISSING');
  if (access === 'reader' && report.has_radar_write_access) throw new RadarDatabaseRejectedError('READER_CAN_WRITE');
}
