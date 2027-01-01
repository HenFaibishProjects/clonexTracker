# AI Dev Radar

Isolated backend module for the LiDa AI Dev Radar. It is disabled by default. Phase 2A contains the configuration, provider registry, database layer and collector contract. It does not collect data, and it has no scheduled jobs.

## Processes and credentials

| Process | Database role | Secrets it needs |
| --- | --- | --- |
| Existing NestJS backend | `ai_dev_radar_reader` | `AI_RADAR_READER_DATABASE_URL` |
| Collector, hosting to be decided | `ai_dev_radar_writer` | `AI_RADAR_WRITER_DATABASE_URL`, `AI_RADAR_GITHUB_TOKEN` (Phase 2B) |

The backend needs neither the writer password nor the GitHub token. `collectors`, `configuration` and `database` do not depend on NestJS, so a standalone process can use them.

## Environment variables

| Variable | Default | Purpose |
| --- | --- | --- |
| `AI_RADAR_ENABLED` | `false` | `true` opens the Radar connection |
| `AI_RADAR_READER_DATABASE_URL` | | `postgresql://user:password@host:port/database`, without parameters |
| `AI_RADAR_WRITER_DATABASE_URL` | | Same format, collector only |
| `AI_RADAR_DATABASE_CA_CERTIFICATE` | | PEM certificate for a private certificate authority. `\n` is accepted |
| `AI_RADAR_RELEASES_INTERVAL_MINUTES` | 30 | 5 to 10080 |
| `AI_RADAR_NEW_ISSUES_INTERVAL_MINUTES` | 60 | 5 to 10080 |
| `AI_RADAR_ISSUE_UPDATES_INTERVAL_MINUTES` | 60 | 5 to 10080 |
| `AI_RADAR_SERVICE_STATUS_INTERVAL_MINUTES` | 10 | 5 to 10080 |
| `AI_RADAR_CHANGELOGS_INTERVAL_MINUTES` | 60 | 5 to 10080 |
| `AI_RADAR_RECONCILIATION_INTERVAL_MINUTES` | 1440 | 5 to 10080 |

Remote connections always verify the server certificate and hostname. An invalid setting leaves Radar off, logs the variable name without its value, and does not affect the application.

## Connection behavior

- The connection opens in the background after the application starts.
- Each attempt has a 5-second connection limit. A round has 3 attempts, followed by a 5-minute pause.
- The pool has at most 3 connections. Statements stop after 10 seconds.
- Radar rejects a role that is a superuser, belongs to another role, or can access tables outside `ai_dev_radar`. The reader is also rejected if it can write.
- `GET /api/ai-dev-radar/health` returns only a status and the check time. Use `/api/health` for hosting health checks, so Radar cannot restart the application.

## Database setup

Migrations are never run by the application. Review them first, take a backup, and connect as a database administrator. Running a migration twice fails without making changes.

A dedicated database is recommended. Roles belong to the whole PostgreSQL server.

```sql
CREATE DATABASE ai_dev_radar;
REVOKE CONNECT, TEMPORARY ON DATABASE ai_dev_radar FROM PUBLIC;
```

```sh
psql -v ON_ERROR_STOP=1 -d ai_dev_radar -f src/ai-dev-radar/migrations/001-roles-and-schema.sql
psql -v ON_ERROR_STOP=1 -d ai_dev_radar -f src/ai-dev-radar/migrations/002-tables.sql
```

Then, in the same database:

```sql
GRANT CONNECT ON DATABASE ai_dev_radar TO ai_dev_radar_reader, ai_dev_radar_writer;
REVOKE ai_dev_radar_owner FROM CURRENT_USER;
```

Set new, unique passwords with `\password ai_dev_radar_reader` and `\password ai_dev_radar_writer` in `psql`. This keeps them out of scripts and shell history. Later migrations need `GRANT ai_dev_radar_owner TO CURRENT_USER` again.

## Tests

`npm run test:ai-dev-radar` builds the backend and runs the tests. Set `AI_RADAR_TEST_PG_PORT`, and `PGUSER` if needed, to include the PostgreSQL tests. Use a disposable local server only. They create and remove temporary databases and the three Radar roles, and stop if those roles already exist.
