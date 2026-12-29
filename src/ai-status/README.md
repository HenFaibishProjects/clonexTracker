# AI Status monitoring

The existing `/api/ai-status/latest` and `/api/ai-status/history` routes serve the LiDa website. The default collection interval is five minutes. Set `AI_STATUS_INTERVAL_MINUTES` to an integer from 5 through 1440 to override it. An absent or invalid value uses five minutes. The dashboard reads the schedule from the API. A browser refresh reads stored results and does not trigger provider requests.

## Provider coverage

| Dashboard ID | Official source | Scope |
| --- | --- | --- |
| `openai` | [Summary JSON](https://status.openai.com/api/v2/summary.json) | API components, including Chat Completions and Responses |
| `anthropic` | [Summary JSON](https://status.claude.com/api/v2/summary.json) | Direct Claude API component |
| `gemini` | [Google Cloud incidents JSON](https://status.cloud.google.com/incidents.json) | Publicly reported Vertex AI and Gemini cloud incidents. Coverage for AI Studio and the Gemini Developer API is incomplete. |
| `mistral` | [Summary JSON](https://status.mistral.ai/api/v2/summary.json) | API components |
| `groq` | [Summary JSON](https://groqstatus.com/api/v2/summary.json) | GroqCloud API and hosted model components |
| `deepseek` | [Official RSS](https://status.deepseek.com/feed.rss?lang=en) | Published incidents affecting API services. Replaces the retired Statuspage routes. |
| `perplexity` | [Summary JSON](https://status.perplexity.com/api/v2/summary.json) | API component |
| `xai` | [Official RSS](https://status.x.ai/feed.xml) | Published API incidents. A global outage and a scoped outage display separately. |
| `cohere` | [Summary JSON](https://status.cohere.com/api/v2/summary.json) | API and model components |

Component summaries reflect the provider's reported state. Incident feeds without an active matching entry convey that the provider has published no matching active incident. API coverage depends on the provider's publishing policy. Maintenance is displayed while an affected component or window is active. Invalid or unrecognized responses are unknown. HTTP and network failures are unreachable. A registry entry without a supported feed would be unsupported and would produce no fabricated samples.

Each outbound attempt has a seven-second timeout with a total attempt deadline. Transient failures get at most one retry with short jittered backoff. HTTP 429 and other responses with a usable `Retry-After` defer requests for that provider. The cooldown survives a process restart. Response times come only from validated status-feed responses and exclude retry delays.

## Schedule and storage

The previous cron expression, `0 3 */2 * *`, scheduled 03:00 on alternating days of the month. Gaps could differ at month boundaries. The new scheduler checks the current schedule slot at startup and wakes on subsequent UTC-aligned slots. An in-process guard and a PostgreSQL transaction-level advisory lock prevent overlapping batches. Persisted slot timestamps suppress duplicate checks after a restart or across replicas.

At a five-minute interval and nine enabled providers, the steady-state budget is 288 rounds per day and 2,592 primary requests per day, or 77,760 per 30 days. One retry can at most double the request count. Provider feed quotas can vary. A free Render web service spins down after 15 minutes without inbound traffic, so its in-process scheduler cannot guarantee continuous monitoring. Always-on compute is needed for a continuous cadence. A separately configured [Render cron job](https://render.com/docs/cronjobs) has a minimum charge of $1 per month and would need a monitoring-only entry point. Hosting tier and billing should be verified before rollout. See [Render free instance limits](https://render.com/docs/free).

Two new tables store one current row per provider and one aggregate row per provider per UTC day. At nine providers this adds up to 3,285 history rows in a 365-day year, versus 946,080 raw samples if every five-minute check generated a new retained row. Each completed check updates the current row and the daily aggregate. History combines old raw checks and new aggregates, including measurement sums and sample counts. Existing `ai_status_checks` records remain available. The API reads up to 366 days per request. The dashboard displays 90 UTC days. A day's status is the most severe observed result. Confirmed service results rank above monitoring failures, and failed check counts remain visible alongside them. The observed operational share uses confirmed checks as its denominator.

## Compatibility and release order

1. After approval, inspect the existing PostgreSQL tables and apply [001-monitoring-summary.sql](migrations/001-monitoring-summary.sql) using the backend database role or an authorized migration role. If using a separate role, grant the backend role the required `SELECT`, `INSERT`, and `UPDATE` permissions on the new tables. Apply the migration with `psql -v ON_ERROR_STOP=1 -f src/ai-status/migrations/001-monitoring-summary.sql` against the reviewed database connection. The SQL creates only the two AI Status tables, within a transaction. TypeORM does not manage those tables.
2. Release the backend, wait for its first completed round, and check both API routes. Compare `checked_at`, `last_successful_check`, `next_check_at`, the interval, and recent history. Release the coordinated frontend once the response is verified.
3. For rollback, the earlier backend can again use the existing raw table. Keep the new tables and their data, including during a frontend rollback.

Latest results retain the array shape and the `provider`, `status`, `checked_at`, `latency_ms`, and `description` fields. `status_detail` provides precise statuses, including separate partial and major outages. The legacy `status` maps both to `outage`, maintenance to `degraded`, and unknown or stale confirmed data to `error`. `id` can be null because new checks are summarized instead of being inserted into the legacy raw table. `response_time_ms` is the replacement for `latency_ms`. The attempt timestamp and last confirmed timestamp are separate. Legacy-only confirmations are flagged as stale. Confirmations become stale after two collection intervals.

History retains the map of providers to dated observations and the `status`, `avg_latency`, and `checks` fields. Clients can use `status_detail`, `avg_response_time_ms`, `successful_checks`, `operational_checks`, `response_samples`, and `response_time_sum_ms`.

## Verification

`npm run test:ai-status` builds the backend and runs the focused tests. To include PostgreSQL integration, set `AI_STATUS_TEST_PG_PORT` and `PGUSER` for an isolated local PostgreSQL instance. That test creates and removes its own disposable database. Run the frontend tests with `node --test tests/ai-status.test.mjs` from the website repository.
