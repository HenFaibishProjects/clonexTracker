const assert = require('node:assert/strict');
const { after, before, beforeEach, test } = require('node:test');
const { spawn } = require('node:child_process');
const { join } = require('node:path');
const { RADAR_TOOLS } = require('../../../dist/ai-dev-radar/configuration/provider-registry');
const { connect, createRadarDatabase, options, port } = require('./support/postgres.cjs');
const { issue, iso, release, World } = require('./support/world.cjs');

const minute = 60_000;
const day = 1_440 * minute;
const start = Date.parse('2027-01-01T10:00:30Z');
let database;
let writer;

if (!options.skip) {
  before(async () => {
    database = await createRadarDatabase();
    writer = await connect('ai_dev_radar_writer', database.name, { poolSize: 3 });
  });
  beforeEach(async () => {
    for (const table of ['releases', 'issues', 'channel_changes', 'service_status_changes', 'daily_signals', 'source_state']) {
      await writer.query(`DELETE FROM ai_dev_radar.${table}`);
    }
  });
  after(async () => {
    await writer.destroy();
    await database.close();
  });
}

const only = (toolId, ...types) => definition => definition.toolId === toolId && types.includes(definition.sourceType);
const state = async (toolId, sourceType) => (await writer.query(
  'SELECT * FROM ai_dev_radar.source_state WHERE tool_id = $1 AND source_type = $2', [toolId, sourceType]))[0];
const count = async table => (await writer.query(`SELECT count(*)::integer AS count FROM ai_dev_radar.${table}`))[0].count;
const snapshot = async () => ({
  releases: await writer.query('SELECT * FROM ai_dev_radar.releases ORDER BY tool_id, external_id'),
  issues: await writer.query('SELECT * FROM ai_dev_radar.issues ORDER BY tool_id, issue_number'),
  channels: await writer.query('SELECT * FROM ai_dev_radar.channel_changes ORDER BY tool_id, channel, observed_at'),
  statuses: await writer.query('SELECT * FROM ai_dev_radar.service_status_changes ORDER BY tool_id, started_at'),
});

test('every available source of all seven tools is stored, and repeated runs change nothing', options, async () => {
  const world = new World(writer, start);
  const first = await world.run();
  assert.deepEqual([...new Set(first.outcomes)], ['succeeded'], world.logger.messages.join('\n'));
  const stored = await snapshot();
  assert.deepEqual([...new Set(stored.releases.map(({ tool_id: id }) => id))].sort(), RADAR_TOOLS.map(({ id }) => id).sort());
  assert.equal(new Set(stored.channels.map(({ tool_id: id }) => id)).size, 4);
  assert.deepEqual(stored.statuses.map(({ tool_id: id }) => id), ['claude-code', 'github-copilot']);
  assert.ok(stored.issues.length > 0 && stored.issues.every(({ kind }) => kind !== 'other'));
  assert.ok(stored.releases.filter(({ version }) => /-/.test(version ?? '')).every(entry => entry.is_prerelease));
  assert.ok(stored.releases.filter(entry => entry.tool_id === 'cursor').every(({ version }) => version === null));

  assert.equal((await world.run()).requests.length, 0, 'nothing was due');
  world.now += day;
  const later = await world.run();
  assert.ok(later.requests.length > 0);
  assert.deepEqual(await snapshot(), stored);
});

test('schedules, one-time loads and daily work run only when due', options, async () => {
  const world = new World(writer, start);
  await world.run();
  world.now += 10 * minute;
  const types = ({ results }) => [...new Set(results.filter(({ outcome }) => outcome === 'succeeded').map(({ sourceType }) => sourceType))];
  assert.deepEqual(types(await world.run()), ['service_status']);
  world.now += 50 * minute;
  assert.deepEqual(types(await world.run()),
    ['service_status', 'github_releases', 'npm_tags', 'rss_changelog', 'github_issues', 'version_signals']);
});

test('an interrupted first load resumes where it stopped', options, async () => {
  const world = new World(writer, start);
  world.issues['openai-codex'] = Array.from({ length: 250 }, (_, index) => issue(index + 1, start - 20 * day + index * minute));
  await world.run(only('openai-codex', 'github_releases', 'github_releases_initial', 'github_issues'));
  let searches = 0;
  world.overrides = [({ url }) => url.pathname === '/search/issues' && ++searches === 2 ? { status: 404 } : null];
  const history = only('openai-codex', 'github_issues_initial');
  assert.deepEqual((await world.run(history)).outcomes, ['failed']);
  assert.equal(await count('issues'), 100);
  assert.equal((await state('openai-codex', 'github_issues_initial')).last_error_code, 'HTTP_404');
  assert.deepEqual((await world.run(history)).outcomes, ['skipped'], 'backoff was ignored');

  world.now += minute;
  const resumed = await world.run(history);
  assert.deepEqual(resumed.outcomes, ['succeeded']);
  assert.equal(resumed.requests.length, 2);
  assert.match(resumed.requests[0].url.searchParams.get('q'), new RegExp(`created:>=${iso(start - 20 * day + 99 * minute)}`));
  assert.equal(await count('issues'), 250);
  world.now += day;
  assert.deepEqual((await world.run(history)).outcomes, ['skipped'], 'a completed first load ran again');
});

test('long release history continues across runs by page', options, async () => {
  const world = new World(writer, start);
  world.releases['openai-codex'] = Array.from({ length: 400 }, (_, index) => release('rust-v0.1.', index, start - index * 300 * minute));
  await world.run(only('openai-codex', 'github_releases'));
  const initial = only('openai-codex', 'github_releases_initial');
  assert.deepEqual((await world.run(initial)).outcomes, ['partial']);
  assert.equal((await state('openai-codex', 'github_releases_initial')).next_page, 16);
  const second = await world.run(initial);
  assert.deepEqual(second.outcomes, ['succeeded']);
  assert.equal(second.requests[0].url.searchParams.get('page'), '16');
  assert.equal(await count('releases'), 400);
});

test('daily reconciliation finds a late release behind an unchanged first page', options, async () => {
  const world = new World(writer, start);
  world.releases['openai-codex'] = Array.from({ length: 60 }, (_, index) => release('rust-v0.1.', index, start - index * 360 * minute));
  await world.run(only('openai-codex', 'github_releases', 'github_releases_initial', 'github_releases_reconcile'));
  world.now += day;
  world.releases['openai-codex'].push({ ...release('rust-v0.2.', 0, start - 10 * day), published_at: iso(start) });
  const { outcomes } = await world.run(only('openai-codex', 'github_releases_reconcile'));
  assert.deepEqual(outcomes, ['succeeded']);
  assert.equal(await count('releases'), 61);
});

test('issue updates are incremental, and changes during a run are not missed', options, async () => {
  const world = new World(writer, start);
  const updates = only('cline', 'github_issues');
  const bug = (number, updatedAt) => issue(number, start - 100 * day, updatedAt, { labels: [{ name: 'Bug' }] });
  world.issues.cline = [];
  await world.run(updates);
  world.issues.cline = Array.from({ length: 230 }, (_, index) => bug(index + 1, start + index * 1_000));
  let requestCount = 0;
  world.overrides = [({ url }) => {
    if (url.pathname.endsWith('/issues') && ++requestCount === 2) {
      world.issues.cline[0] = { ...world.issues.cline[0], updated_at: iso(start + 400_000), state: 'closed', state_reason: 'completed' };
    }
    return null;
  }];
  world.now += 60 * minute;
  assert.deepEqual((await world.run(updates)).outcomes, ['succeeded']);
  assert.equal(await count('issues'), 230);
  const [changed] = await writer.query("SELECT state, evidence_level FROM ai_dev_radar.issues WHERE issue_number = 1");
  assert.deepEqual(changed, { state: 'closed', evidence_level: 'reported' });
  assert.equal((await state('cline', 'github_issues')).cursor_at.getTime(), Math.floor((start + 400_000) / 1_000) * 1_000);

  world.now += 60 * minute;
  await world.run(updates);
  world.now += 60 * minute;
  const unchanged = await world.run(updates);
  assert.ok(unchanged.requests[0].headers['If-None-Match'], 'the stored ETag was not used');
});

test('more than one page of issues with the same update time is read completely', options, async () => {
  const world = new World(writer, start);
  const updates = only('openai-codex', 'github_issues');
  world.issues['openai-codex'] = [];
  await world.run(updates);
  world.now += 60 * minute;
  world.issues['openai-codex'] = Array.from({ length: 250 }, (_, index) => issue(index + 1, start, start + minute));
  assert.deepEqual((await world.run(updates)).outcomes, ['succeeded']);
  assert.equal(await count('issues'), 250);
});

test('older data never replaces newer data, and reclassified issues are removed', options, async () => {
  const world = new World(writer, start);
  const jobs = only('openai-codex', 'github_releases', 'github_releases_initial', 'github_issues', 'github_issues_initial');
  const created = start - day;
  world.issues['openai-codex'] = [issue(1, created, start, { title: 'New title' }), issue(2, created, start)];
  const staleSearch = [issue(1, created, created, { title: 'Old title' }), issue(2, created, created, { labels: [] })];
  world.overrides = [({ url }) => url.pathname === '/search/issues'
    ? { body: { total_count: 2, incomplete_results: false, items: staleSearch } } : null];
  await world.run(jobs);
  assert.deepEqual((await writer.query('SELECT title FROM ai_dev_radar.issues ORDER BY issue_number')).map(({ title }) => title),
    ['New title', 'Issue 2']);
  world.now += 60 * minute;
  world.issues['openai-codex'][1] = issue(2, created, start + minute, { labels: [{ name: 'enhancement' }] });
  await world.run(jobs);
  assert.equal(await count('issues'), 1);
});

test('two collectors cannot process the same source together', options, async () => {
  const world = new World(writer, start);
  const select = only('claude-code', 'service_status');
  let finishRequest;
  let requestStarted;
  const started = new Promise(resolve => { requestStarted = resolve; });
  world.overrides = [() => new Promise(resolve => { finishRequest = () => resolve(null); requestStarted(); })];
  const first = world.run(select);
  await started;
  const second = await new World(writer, start).run(select);
  assert.deepEqual([second.outcomes, second.requests.length], [['skipped'], 0]);
  finishRequest();
  assert.deepEqual((await first).outcomes, ['succeeded']);
  assert.equal(await count('service_status_changes'), 1);
});

test('a collector that lost its lease cannot write', options, async () => {
  const world = new World(writer, start);
  world.overrides = [async () => {
    await writer.query('UPDATE ai_dev_radar.source_state SET lease_owner = gen_random_uuid()');
    return null;
  }];
  assert.deepEqual((await world.run(only('claude-code', 'service_status'))).outcomes, ['failed']);
  assert.equal(await count('service_status_changes'), 0);
  assert.equal((await state('claude-code', 'service_status')).consecutive_failures, 0, 'the new owner was changed');
});

test('a failing source does not affect others, backs off and keeps its data', options, async () => {
  const world = new World(writer, start);
  const select = ({ sourceType }) => ['service_status', 'rss_changelog'].includes(sourceType);
  await world.run(select);
  const stored = await snapshot();
  world.overrides = [({ url }) => url.hostname === 'www.githubstatus.com' ? { body: '<html>changed</html>' }
    : url.hostname === 'cursor.com' ? { body: '<html></html>' } : null];
  for (const wait of [60, 1, 2]) {
    world.now += wait * minute;
    const { results } = await world.run(select);
    assert.deepEqual(results.filter(({ outcome }) => outcome === 'failed').map(({ toolId }) => toolId), ['github-copilot', 'cursor']);
  }
  const failed = await state('github-copilot', 'service_status');
  assert.deepEqual([failed.consecutive_failures, failed.last_error_code], [3, 'RESPONSE_INVALID']);
  assert.equal(failed.retry_after_at.getTime(), world.now + 4 * minute);
  assert.ok(world.logger.messages.some(message => message.includes('failed 3 times in a row')));
  assert.deepEqual(await snapshot(), stored);

  world.overrides = [];
  world.now += 4 * minute;
  await world.run(select);
  assert.equal((await state('github-copilot', 'service_status')).consecutive_failures, 0);
});

test('a GitHub limit stops all GitHub work, survives a restart and does not count as a source failure', options, async () => {
  const world = new World(writer, start);
  world.overrides = [({ url }) => url.hostname === 'api.github.com' ? { status: 429, headers: { 'retry-after': '900' } } : null];
  const first = await world.run();
  assert.equal(first.requests.filter(({ url }) => url.hostname === 'api.github.com').length, 1);
  assert.ok(first.results.filter(({ sourceType }) => sourceType === 'service_status').every(({ outcome }) => outcome === 'succeeded'));
  assert.ok(!first.outcomes.includes('failed'));
  assert.equal((await state('claude-code', 'github_releases')).consecutive_failures, 0);

  world.overrides = [];
  const restarted = await world.run();
  assert.equal(restarted.requests.length, 0);
  world.now += 15 * minute;
  const resumed = await world.run();
  assert.ok(resumed.results.filter(({ sourceType }) => sourceType.startsWith('github_')).every(({ outcome }) => outcome === 'succeeded'));
});

test('no transaction is open during an outbound request', options, async () => {
  const world = new World(writer, start);
  let checkedCount = 0;
  world.overrides = [async () => {
    const open = await database.admin.query(`SELECT state FROM pg_stat_activity
      WHERE usename = 'ai_dev_radar_writer' AND datname = current_database() AND xact_start IS NOT NULL`);
    assert.deepEqual(open, []);
    checkedCount++;
    return null;
  }];
  const { outcomes } = await world.run();
  assert.ok(checkedCount > 20 && !outcomes.includes('failed'));
});

test('channel and service status history records changes only', options, async () => {
  const world = new World(writer, start);
  const select = ({ toolId, sourceType }) => toolId === 'claude-code' && ['npm_tags', 'service_status'].includes(sourceType);
  await world.run(select);
  const component = world.statuses['claude-code'].components.find(({ name }) => name === 'Claude Code');
  world.now += 30 * minute;
  component.status = 'major_outage';
  world.tags['claude-code'].stable = '2.1.353';
  delete world.tags['claude-code'].next;
  await world.run(select);
  world.now += 30 * minute;
  component.status = 'operational';
  await world.run(select);

  const { channels, statuses: periods } = await snapshot();
  assert.deepEqual(channels.map(({ channel, version }) => [channel, version]),
    [['latest', '2.1.358'], ['next', '2.1.358'], ['stable', '2.1.352'], ['stable', '2.1.353']]);
  assert.deepEqual(periods.map(({ status }) => status), ['operational', 'major_outage', 'operational']);
  assert.deepEqual(periods.map(({ ended_at: end }) => end?.getTime() ?? null), [start + 30 * minute, start + 60 * minute, null]);
});

test('retention deletes only old pre-releases and issues', options, async () => {
  const insertRelease = (id, isPrerelease, age) => writer.query(`INSERT INTO ai_dev_radar.releases
    (tool_id, external_id, title, is_prerelease, published_at, source_url) VALUES ('cline', $1, $1, $2, $3, 'https://github.com')`,
  [id, isPrerelease, new Date(start - age * day)]);
  const insertIssue = (number, age) => writer.query(`INSERT INTO ai_dev_radar.issues (tool_id, issue_number, title, source_url, state,
    kind, evidence_level, classification_rule, created_at, updated_at) VALUES ('cline', $1, 't', 'u', 'open', 'bug', 'reported', 'r', $2, $2)`,
  [number, new Date(start - age * day)]);
  await insertRelease('old stable', false, 400);
  await insertRelease('old preview', true, 91);
  await insertRelease('recent preview', true, 89);
  await insertIssue(1, 181);
  await insertIssue(2, 179);
  await new World(writer, start).run(({ sourceType }) => sourceType === 'retention');
  const { releases, issues } = await snapshot();
  assert.deepEqual(releases.map(({ external_id: id }) => id), ['old stable', 'recent preview']);
  assert.deepEqual(issues.map(({ issue_number: number }) => number), [2]);
});

test('a stopped or slow collector keeps finished pages and releases its lease', options, async () => {
  const world = new World(writer, start);
  world.issues['openai-codex'] = Array.from({ length: 150 }, (_, index) => issue(index + 1, start - day + index * minute));
  await world.run(only('openai-codex', 'github_releases', 'github_releases_initial', 'github_issues'));
  const history = only('openai-codex', 'github_issues_initial');
  let searches = 0;
  const hangOnSecondPage = ({ signal }) => ++searches % 2 === 0 && new Promise((resolve, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
  });
  world.overrides = [hangOnSecondPage];
  const limits = { collectorMilliseconds: 500, abortGraceMilliseconds: 2_000, runMilliseconds: 10_000 };
  assert.deepEqual((await world.run(history, { limits })).outcomes, ['timed_out']);
  const timedOut = await state('openai-codex', 'github_issues_initial');
  assert.deepEqual([timedOut.last_error_code, timedOut.lease_owner, await count('issues')], ['COLLECTOR_TIMED_OUT', null, 100]);

  world.now += minute;
  world.overrides = [({ signal }) => new Promise((resolve, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
  })];
  const shutdown = new AbortController();
  setTimeout(() => shutdown.abort(Object.assign(new Error('stop'), { code: 'INTERRUPTED' })), 300);
  await world.run(history, { shutdown: shutdown.signal });
  const interrupted = await state('openai-codex', 'github_issues_initial');
  assert.deepEqual([interrupted.consecutive_failures, interrupted.lease_owner], [1, null]);
});

test('the command reports a clear exit code without contacting providers', options, async () => {
  const command = join(__dirname, '../../../dist/ai-dev-radar/collect.js');
  const run = (values, ...commandArguments) => new Promise(resolve => {
    const environment = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('AI_RADAR_')));
    const child = spawn(process.execPath, [command, ...commandArguments], { env: { ...environment, ...values } });
    let output = '';
    for (const stream of [child.stdout, child.stderr]) stream.on('data', data => { output += data; });
    child.on('close', code => resolve({ code, output }));
  });
  const ready = {
    AI_RADAR_ENABLED: 'true',
    AI_RADAR_WRITER_DATABASE_URL: `postgresql://ai_dev_radar_writer:test-only@127.0.0.1:${port}/${database.name}`,
  };
  const results = await Promise.all([
    run({}), run(ready, '--tool', '_maintenance'), run(ready, '--tool', 'cline'), run(ready, '--tool', 'unknown'),
    run({ AI_RADAR_ENABLED: 'true' }), run(ready, '--unknown'),
  ]);
  assert.deepEqual(results.map(({ code }) => code), [0, 0, 1, 2, 2, 2], JSON.stringify(results));
  assert.match(results[2].output, /AI_RADAR_GITHUB_TOKEN is missing/);
  assert.ok(results.every(({ output }) => !output.includes('test-only')));
});
