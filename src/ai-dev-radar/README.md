# AI Dev Radar

Isolated backend module for the LiDa AI Dev Radar. It is disabled by default. The backend only opens a read-only connection. A separate command collects data, runs the work that is due, and exits. Nothing in this repository schedules that command.

## Processes and credentials

| Process | Database role | Secrets it needs |
| --- | --- | --- |
| Existing NestJS backend | `ai_dev_radar_reader` | `AI_RADAR_READER_DATABASE_URL` |
| Collector, hosting to be decided | `ai_dev_radar_writer` | `AI_RADAR_WRITER_DATABASE_URL`, `AI_RADAR_GITHUB_TOKEN` |

The backend needs neither the writer password nor the GitHub token. The collector code does not depend on NestJS or on other application modules.

## Environment variables

| Variable | Default | Purpose |
| --- | --- | --- |
| `AI_RADAR_ENABLED` | `false` | `true` opens the Radar connection |
| `AI_RADAR_READER_DATABASE_URL` | | `postgresql://user:password@host:port/database`, without parameters |
| `AI_RADAR_WRITER_DATABASE_URL` | | Same format, collector only |
| `AI_RADAR_DATABASE_CA_CERTIFICATE` | | PEM certificate for a private certificate authority. `\n` is accepted |
| `AI_RADAR_GITHUB_TOKEN` | | Collector only. Fine-grained token without permissions |
| `AI_RADAR_GITHUB_ALLOW_UNAUTHENTICATED` | `false` | Local development only. `true` allows GitHub requests without a token |
| `AI_RADAR_RELEASES_INTERVAL_MINUTES` | 30 | 5 to 10080 |
| `AI_RADAR_NEW_ISSUES_INTERVAL_MINUTES` | 60 | 5 to 10080 |
| `AI_RADAR_ISSUE_UPDATES_INTERVAL_MINUTES` | 60 | 5 to 10080 |
| `AI_RADAR_SERVICE_STATUS_INTERVAL_MINUTES` | 10 | 5 to 10080 |
| `AI_RADAR_CHANGELOGS_INTERVAL_MINUTES` | 60 | 5 to 10080 |
| `AI_RADAR_RECONCILIATION_INTERVAL_MINUTES` | 1440 | 5 to 10080 |

Remote connections always verify the server certificate and hostname. An invalid setting leaves Radar off, logs the variable name without its value, and does not affect the application.

The issue request returns both new and changed issues, so it runs at the shorter of the two issue intervals.

## Collector

```sh
npm run build
npm run collect:ai-dev-radar
npm run collect:ai-dev-radar -- --tool cursor --source rss_changelog --ignore-schedule
```

The command reads only its environment and does not load `.env`. `--tool` and `--source` select a single collector. `--ignore-schedule` runs it before it is due, but never ignores a lease or a waiting period.

| Exit code | Meaning |
| --- | --- |
| 0 | All due work finished, continues in the next run, or is waiting. Also used when Radar is disabled |
| 1 | At least one source failed, the run was stopped, or the GitHub token is missing |
| 2 | The collector could not start: settings, arguments or database |

| `source_type` | Work |
| --- | --- |
| `service_status`, `npm_tags`, `rss_changelog` | Stores changes of status, channels and changelog entries |
| `github_releases` | Releases since the last success, with a 2-day overlap |
| `github_issues` | Issues updated since the stored cursor, oldest first, with a 3-minute overlap |
| `github_releases_initial`, `github_issues_initial` | One first load of 90 days of releases and 30 days of issues |
| `github_releases_reconcile`, `github_issues_reconcile` | Daily second reading of 30 days of releases and 2 days of issue updates |
| `version_signals` | Links issues to fixes in release notes and evaluates stable versions. Makes no requests |
| `retention` | Deletes pre-releases after 90 days and issues 180 days after their last update |

- **State:** each tool and source has one `source_state` row with its cursor, ETag, lease and failures. Data and cursor are saved in the same transaction, after the request. A collector that lost its lease cannot write.
- **Issue order:** every page restarts from the last stored update time. An issue that changes during the run moves ahead of the reading position, so it is not missed.
- **Failures:** temporary errors are retried twice. After that, the source waits 1 minute, doubling up to 60 minutes. Other sources continue.
- **Rate limits:** waiting periods are stored under the tool id `_rate_limit`, apply to every source of that host, and survive a restart. First loads and reconciliation stop below 20% of the allowance.
- **Limits:** 30 seconds and 16 MB per response, 2 minutes per source, and no new source after 7 minutes.
- **Classification:** only the labels, types and template headings listed in the provider registry are used. Other issues are not stored, and a stored issue is deleted when it stops matching.
- **Versions:** an affected version comes only from the version field of an issue template, and only if that release is stored.
- **Evidence:** `reported` by default, `acknowledged` for labels applied by maintainers, `fixed` for issues closed as completed and named in a fix line of the release notes. Labels applied by bots do not raise the level.
- **Status sources:** a `service_status` source is collected only if `isAccessVerified` is `true` in the registry.
- **Not stored:** issue authors, bodies and comments.

## Version signals

Evaluated for stable versions, in this order:

| Signal | Rule |
| --- | --- |
| `too_early` | Less than 48 hours old |
| `superseded_quickly` | Replaced by a higher stable version within 24 hours |
| `not_enough_data` | No regression data, or fewer than 3 earlier versions with data |
| `elevated_reports` | At least 5 regressions and twice the median of up to 5 earlier versions |
| `no_unusual_signal` | None of the above |

Reports count if they were created within 7 days of the release, name that version and are not duplicates. Versions released before issue collection began have `null` counts. Only Claude Code currently labels regressions, so other tools receive `not_enough_data` unless an earlier rule applies.

## API

All routes are `GET` under `/api/ai-dev-radar`, read only from the database, and return 503 `RADAR_UNAVAILABLE` while Radar is disabled.

| Route | Parameters |
| --- | --- |
| `/health` | |
| `/overview` | |
| `/timeline` | `tool`, `type` (`release`, `service_status`), `includePrerelease`, `cursor`, `limit` |
| `/tools/:toolId/releases` | `includePrerelease`, `cursor`, `limit` |
| `/tools/:toolId/issues` | `kind`, `evidenceLevel`, `version`, `state`, `cursor`, `limit` |
| `/tools/:toolId/compare` | `from`, `to` |

`limit` is 30 by default and at most 100. Unknown parameters are refused. Errors contain `statusCode`, `code` and `message`, and are not cached. The backend must use the same interval settings as the collector, because they decide when data is stale.

To add a tool that uses existing source types, add one entry to `configuration/provider-registry.ts` and recorded test data.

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

`npm run test:ai-dev-radar` builds the backend and runs the tests. Set `AI_RADAR_TEST_PG_PORT`, and `PGUSER` if needed, to include the PostgreSQL tests. Use a disposable local server only. Tests use recorded responses and never contact providers. They create and remove temporary databases and the three Radar roles, and stop if those roles already exist.
