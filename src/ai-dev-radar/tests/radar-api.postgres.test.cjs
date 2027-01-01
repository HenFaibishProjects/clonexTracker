const assert = require('node:assert/strict');
const { after, before, test } = require('node:test');
const { Logger } = require('@nestjs/common');
const { NestFactory } = require('@nestjs/core');
const { AiDevRadarModule } = require('../../../dist/ai-dev-radar/ai-dev-radar.module');
const { RadarDatabase } = require('../../../dist/ai-dev-radar/database/radar-database');
const { connect, createRadarDatabase, options, port } = require('./support/postgres.cjs');
const { issue, release, World } = require('./support/world.cjs');

const minute = 60_000;
const day = 1_440 * minute;
const start = Math.floor(Date.now() / 1_000) * 1_000;
const names = ['AI_RADAR_ENABLED', 'AI_RADAR_READER_DATABASE_URL'];
const previous = names.map(name => [name, process.env[name]]);
let database;
let writer;
let application;
let address;
let world;

const form = version => `### Claude Code Version\n\n${version} (Claude Code)\n\n### Platform\n\nOther`;
const regression = (number, version, createdAt, changes = {}) => issue(number, createdAt, createdAt,
  { body: form(version), labels: [{ name: 'regression' }], ...changes });

async function get(path) {
  const response = await fetch(`${address}/api/ai-dev-radar${path}`);
  return { status: response.status, cache: response.headers.get('cache-control'), body: await response.json() };
}

async function readAll(path) {
  const items = [];
  for (let cursor = ''; cursor !== null;) {
    const { status, body } = await get(`${path}${path.includes('?') ? '&' : '?'}limit=7${cursor && `&cursor=${cursor}`}`);
    assert.equal(status, 200);
    items.push(...body.items);
    cursor = body.nextCursor;
  }
  return items;
}

if (!options.skip) {
  before(async () => {
    database = await createRadarDatabase();
    writer = await connect('ai_dev_radar_writer', database.name, { poolSize: 3 });
    Object.assign(process.env, {
      AI_RADAR_ENABLED: 'true', AI_RADAR_READER_DATABASE_URL: `postgresql://ai_dev_radar_reader:test-only@127.0.0.1:${port}/${database.name}`,
    });
    Logger.overrideLogger(false);
    application = await NestFactory.create(AiDevRadarModule, { logger: false });
    application.setGlobalPrefix('api');
    await application.listen(0, '127.0.0.1');
    address = await application.getUrl();
    for (let attempt = 0; attempt < 100 && application.get(RadarDatabase).getState() !== 'available'; attempt++) {
      await new Promise(resolve => setTimeout(resolve, 50));
    }
  });
  after(async () => {
    await application.close();
    for (const [name, value] of previous) value === undefined ? delete process.env[name] : process.env[name] = value;
    await writer.destroy();
    await database.close();
  });
}

test('the API reports that no data exists before the first collection', options, async () => {
  const { status, body, cache } = await get('/overview');
  assert.deepEqual([status, body.code, body.statusCode], [503, 'RADAR_UNAVAILABLE', 503]);
  assert.equal(cache, 'no-store');
});

test('collected data is classified, evaluated and returned by the overview', options, async () => {
  world = new World(writer, start);
  world.releases['claude-code'] = [1, 2, 3, 4, 5, 6].map(patch => release('v2.1.', patch, start - (28 - patch * 4) * day));
  const reportedAt = start - 3 * day;
  world.issues['claude-code'] = [
    ...Array.from({ length: 6 }, (_, index) => regression(index + 1, '2.1.6', reportedAt + index * minute)),
    regression(10, '2.1.6', reportedAt, { state: 'closed', state_reason: 'duplicate' }),
    regression(11, '2.1.3', start - 15 * day),
    regression(12, '2.1.2', start - 19 * day, { state: 'closed', state_reason: 'completed' }),
    regression(13, '2.1.2', start - 19 * day, { state: 'closed', state_reason: 'completed' }),
    regression(14, '2.1.2', start - 19 * day),
    regression(15, '8.8.8', start - 2 * day),
  ];
  world.releases['claude-code'][3].body = '- Fixed a crash (anthropics/claude-code#12)\n- Fixed a hang (#14)';
  const results = await world.run();
  assert.ok(!results.outcomes.includes('failed'), world.logger.messages.join('\n'));

  const { status, body, cache } = await get('/overview');
  assert.deepEqual([status, cache, body.tools.length], [200, 'public, max-age=60', 7]);
  const tool = id => body.tools.find(candidate => candidate.id === id);
  const claude = tool('claude-code');
  assert.equal(claude.latestRelease.version, '2.1.6');
  assert.deepEqual(claude.signal, {
    code: 'elevated_reports', bugReports: 0, regressionReports: 6, evaluatedOn: new Date(start).toISOString().slice(0, 10),
  });
  assert.equal(claude.channels.stable, '2.1.352');
  assert.equal(claude.serviceStatus.sourceUrl, 'https://status.claude.com');
  assert.ok(claude.sources.every(({ isStale, reason }) => !isStale && reason === null));

  const cursor = tool('cursor');
  assert.equal(cursor.latestRelease.version, null);
  assert.deepEqual([cursor.coverage.issues, cursor.coverage.serviceStatus, cursor.serviceStatus], ['unavailable', 'unavailable', null]);
  assert.deepEqual([cursor.signal.code, cursor.signal.bugReports, cursor.signal.regressionReports], ['not_enough_data', null, null]);
  assert.equal(tool('openai-codex').signal.regressionReports, null, 'a missing regression signal was shown as zero');
  assert.equal(tool('github-copilot').latestRelease.version, '1.0.129');
});

test('only completed issues referenced in release notes are shown as fixed', options, async () => {
  const fixed = await readAll('/tools/claude-code/issues?evidenceLevel=fixed');
  assert.deepEqual(fixed.map(entry => [entry.number, entry.fixedInVersion, entry.evidenceRule]), [[12, '2.1.4', 'release_notes']]);
  const all = await readAll('/tools/claude-code/issues');
  assert.equal(all.length, 12);
  assert.ok(all.every(entry => entry.sourceUrl.startsWith('https://github.com/') && entry.classificationRule === 'label:regression'));
  assert.equal(all.find(({ number }) => number === 15).affectedVersion, null, 'an unknown version was attributed');

  world.now += 60 * minute;
  Object.assign(world.issues['claude-code'].find(({ number }) => number === 12),
    { state: 'open', state_reason: 'reopened', updated_at: new Date(world.now - minute).toISOString() });
  await world.run();
  assert.deepEqual(await readAll('/tools/claude-code/issues?evidenceLevel=fixed'), [], 'a reopened issue stayed fixed');
});

test('lists are filtered and paginated without gaps or duplicates', options, async () => {
  const numbers = async path => (await readAll(path)).map(({ number }) => number).sort((first, second) => first - second);
  assert.deepEqual(await numbers('/tools/claude-code/issues?version=2.1.2'), [12, 13, 14]);
  assert.deepEqual(await numbers('/tools/claude-code/issues?state=closed'), [10, 13]);
  assert.deepEqual(await numbers('/tools/claude-code/issues?kind=bug'), []);
  const unavailable = (await get('/tools/cursor/issues')).body;
  assert.deepEqual(unavailable, { items: [], nextCursor: null, coverage: 'unavailable' });

  const versions = async path => (await readAll(path)).map(({ version }) => version);
  assert.deepEqual(await versions('/tools/claude-code/releases'), ['2.1.6', '2.1.5', '2.1.4', '2.1.3', '2.1.2', '2.1.1']);
  assert.ok((await versions('/tools/openai-codex/releases')).every(version => !version.includes('-')));
  assert.ok((await versions('/tools/openai-codex/releases?includePrerelease=true')).includes('0.181.0-alpha.34'));

  const timeline = await readAll('/timeline?includePrerelease=true');
  const [{ count }] = await writer.query('SELECT count(*)::integer AS count FROM ai_dev_radar.releases');
  assert.equal(timeline.length, count);
  assert.equal(new Set(timeline.map(entry => `${entry.toolId} ${entry.sourceUrl}`)).size, count);
  assert.deepEqual(timeline.map(({ occurredAt }) => occurredAt), timeline.map(({ occurredAt }) => occurredAt).sort().reverse());
});

test('service status impairments appear in the timeline with their source', options, async () => {
  world.statuses['claude-code'].components.find(({ name }) => name === 'Claude Code').status = 'partial_outage';
  world.now += 10 * minute;
  await world.run();
  const { body } = await get('/timeline?type=service_status');
  assert.deepEqual(body.items.map(entry => [entry.toolId, entry.status, entry.endedAt, entry.sourceUrl]),
    [['claude-code', 'partial_outage', null, 'https://status.claude.com']]);
  assert.deepEqual((await get('/timeline?type=service_status&tool=cursor')).body.items, []);
});

test('versions can be compared when the tool publishes them', options, async () => {
  const { status, body } = await get('/tools/claude-code/compare?from=2.1.3&to=2.1.6');
  assert.equal(status, 200);
  assert.deepEqual([body.from.version, body.to.version], ['2.1.3', '2.1.6']);
  assert.deepEqual(body.newerStableReleases.map(({ version }) => version), ['2.1.6', '2.1.5', '2.1.4']);
  assert.deepEqual(body.referencedFixes, []);
  const code = async path => (({ status: result, body: error }) => [result, error.code])(await get(path));
  assert.deepEqual(await code('/tools/claude-code/compare?from=2.1.6&to=2.1.3'), [400, 'INVALID_REQUEST']);
  assert.deepEqual(await code('/tools/claude-code/compare?from=2.1.3&to=7.7.7'), [404, 'VERSION_NOT_FOUND']);
  assert.deepEqual(await code('/tools/cursor/compare?from=3.0.0&to=3.1.0'), [422, 'COMPARISON_NOT_SUPPORTED']);
  assert.deepEqual(await code('/tools/unknown/releases'), [404, 'TOOL_NOT_FOUND']);
  assert.deepEqual(await code('/timeline?tool=unknown'), [404, 'TOOL_NOT_FOUND']);
});

test('invalid parameters are refused with a consistent error', options, async () => {
  const forged = values => Buffer.from(JSON.stringify(values)).toString('base64url');
  const paths = ['/timeline?limit=0', '/timeline?limit=101', '/timeline?limit=x', '/timeline?type=other', '/timeline?unknown=1',
    '/timeline?limit=5&limit=6', '/timeline?cursor=abc', `/timeline?cursor=${forged(['2027-01-01T00:00:00.000Z', "x' OR 1=1"])}`,
    `/tools/cline/issues?cursor=${forged(['2027-99-01T00:00:00.000Z', '1'])}`,
    `/tools/cline/issues?cursor=${forged(['2027-01-01T00:00:00.000Z', '9999999999999999999'])}`,
    '/tools/cline/issues?kind=other', '/tools/cline/issues?version=1', '/tools/cline/releases?includePrerelease=yes',
    '/tools/cline/compare?from=1.0.0', '/tools/cline/issues?state[]=open'];
  for (const path of paths) {
    const { status, body, cache } = await get(path);
    assert.deepEqual([status, body.code, body.statusCode], [400, 'INVALID_REQUEST', 400], path);
    assert.deepEqual(Object.keys(body).sort(), ['code', 'message', 'statusCode']);
    assert.equal(cache, 'no-store');
  }
});

test('old data is marked as stale, and database failures do not reveal details', options, async t => {
  await writer.query("UPDATE ai_dev_radar.source_state SET last_success_at = now() - interval '61 minutes' WHERE source_type = 'npm_tags'");
  await writer.query("UPDATE ai_dev_radar.source_state SET consecutive_failures = 2 WHERE source_type = 'rss_changelog'");
  const { body } = await get('/overview');
  const source = (toolId, type) => body.tools.find(({ id }) => id === toolId).sources.find(candidate => candidate.type === type);
  assert.deepEqual([source('claude-code', 'npm_tags').isStale, source('cursor', 'rss_changelog').reason], [true, 'failing']);

  const dataSource = application.get(RadarDatabase).getDataSource();
  t.mock.method(dataSource, 'query', async () => { throw new Error('secret connection detail'); });
  const failure = await get('/overview');
  assert.deepEqual([failure.status, failure.body.code], [503, 'RADAR_UNAVAILABLE']);
  assert.ok(!JSON.stringify(failure.body).includes('secret'));
});
