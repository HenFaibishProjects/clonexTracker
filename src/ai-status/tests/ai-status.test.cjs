const assert = require('node:assert/strict');
const { test } = require('node:test');
const { AxiosError } = require('axios');
const { of, throwError, TimeoutError } = require('rxjs');
const {
  PROVIDERS, InvalidStatusFeed, parseGoogleIncidents, parseXaiRss, parseDeepSeekRss,
} = require('../../../dist/ai-status/ai-status.providers');
const { checkProvider } = require('../../../dist/ai-status/ai-status.monitor');
const { monitoringIntervalMs, monitoringSlot } = require('../../../dist/ai-status/ai-status.settings');
const { AiStatusScheduler } = require('../../../dist/ai-status/ai-status.scheduler');

const registry = new Map(PROVIDERS.map(provider => [provider.id, provider]));
const summary = components => ({
  status: { indicator: 'none', description: 'All Systems Operational' },
  components: components.map(([name, status, id]) => ({ name, status, id })),
});
const openai = status => summary([['Chat Completions', status, 'chat'], ['Responses', 'operational', 'responses']]);
const rss = (domain, items) => `<rss version="2.0"><channel><title>Status</title><link>https://${domain}</link>${items}</channel></rss>`;
const item = (link, description, severity = '') => `<item><title>Incident</title><link>${link}</link><description><![CDATA[${description}]]></description>${severity}</item>`;

test('registry has all nine frontend backend keys and unique official HTTPS routes', () => {
  assert.deepEqual([...registry.keys()].sort(),
    ['anthropic', 'cohere', 'deepseek', 'gemini', 'groq', 'mistral', 'openai', 'perplexity', 'xai']);
  assert.equal(registry.size, PROVIDERS.length);
  assert.equal(new Set(PROVIDERS.map(p => p.url)).size, PROVIDERS.length);
  assert.ok(PROVIDERS.every(p => new URL(p.url).protocol === 'https:'));
});

test('status components distinguish operational, degraded, partial and major outages', () => {
  const parse = registry.get('openai').parse;
  for (const [component, state] of [
    ['operational', 'operational'], ['degraded_performance', 'degraded'],
    ['partial_outage', 'partial_outage'], ['major_outage', 'major_outage'],
    ['under_maintenance', 'maintenance'],
  ]) assert.equal(parse(openai(component)).status, state);
  assert.throws(() => parse(summary([['ChatGPT', 'operational']])), InvalidStatusFeed);
  assert.throws(() => parse(openai('unexpected')), InvalidStatusFeed);
});

test('maintenance windows and unrelated products are scoped to monitored components', () => {
  const parse = registry.get('openai').parse;
  const body = openai('operational');
  body.status.indicator = 'critical';
  body.components.push({ id: 'consumer', name: 'ChatGPT', status: 'major_outage' });
  body.scheduled_maintenances = [
    { status: 'in_progress', components: [{ id: 'consumer' }] },
    { status: 'scheduled', components: [{ id: 'chat' }] },
  ];
  assert.equal(parse(body).status, 'operational');
  body.scheduled_maintenances[1].status = 'in_progress';
  assert.equal(parse(body).status, 'maintenance');
});

test('Google Cloud impact, scope and response validation are explicit', () => {
  const cloud = {
    begin: '2026-01-01T00:00:00Z', end: null, affected_products: [{ title: 'Vertex AI' }],
    status_impact: 'SERVICE_OUTAGE', severity: 'high',
  };
  assert.equal(parseGoogleIncidents([cloud]).status, 'major_outage');
  assert.equal(parseGoogleIncidents([{ ...cloud, severity: 'medium' }]).status, 'partial_outage');
  assert.equal(parseGoogleIncidents([{ ...cloud, status_impact: 'SERVICE_DISRUPTION' }]).status, 'degraded');
  assert.equal(parseGoogleIncidents([{ ...cloud, affected_products: [{ title: 'Cloud storage' }] }]).status, 'operational');
  assert.throws(() => parseGoogleIncidents([{}]), InvalidStatusFeed);
});

test('xAI RSS requires valid XML and distinguishes API scope and actual lifecycle', () => {
  const text = '<h3>Status: MONITORING</h3><p>The root cause has been resolved and is being monitored.</p>';
  const outage = '<category>outage</category><category>monitoring</category>';
  const regional = item('https://status.x.ai/api-us/id', text, outage);
  const consumer = item('https://status.x.ai/ios-app/id', text, outage);
  assert.equal(parseXaiRss(rss('status.x.ai', regional)).status, 'partial_outage');
  assert.equal(parseXaiRss(rss('status.x.ai', regional.replace('api-us', 'api-global'))).status, 'major_outage');
  assert.equal(parseXaiRss(rss('status.x.ai', consumer)).status, 'operational');
  assert.equal(parseXaiRss(rss('status.x.ai', regional.replace('MONITORING', 'RESOLVED'))).status, 'operational');
  for (const bad of ['<html>failure</html>', rss('other.example', ''), '<rss><channel>', rss('status.x.ai', '<item/>')]) {
    assert.throws(() => parseXaiRss(bad), InvalidStatusFeed);
  }
});

test('DeepSeek RSS scopes active incidents to monitored API components', () => {
  const active = '<item><title>API Partially Unavailable</title><link>https://status.deepseek.com/incidents/1</link>'
    + '<description>&lt;strong&gt;Status:&lt;/strong&gt; Investigating&lt;br/&gt;'
    + '&lt;strong&gt;Affected components:&lt;/strong&gt; Flash (API Service)</description></item>';
  assert.equal(parseDeepSeekRss(rss('status.deepseek.com', active)).status, 'partial_outage');
  assert.equal(parseDeepSeekRss(rss('status.deepseek.com', active.replace('Investigating', 'Resolved'))).status, 'operational');
  assert.equal(parseDeepSeekRss(rss('status.deepseek.com', active.replace('API Service', 'Web Service'))).status, 'operational');
});

test('valid readings measure the status endpoint; malformed bodies are unknown', async () => {
  const http = { get: () => of({ data: openai('operational') }) };
  const result = await checkProvider(http, registry.get('openai'));
  assert.equal(result.status, 'operational');
  assert.ok(result.responseTimeMs >= 0);
  const invalid = await checkProvider({ get: () => of({ data: '<html />' }) }, registry.get('openai'));
  assert.equal(invalid.status, 'unknown');
  assert.equal(invalid.responseTimeMs, null);
});

test('timeouts get one retry with bounded backoff and cannot become operational', async () => {
  let requests = 0;
  const backoffs = [];
  const http = { get: () => {
    requests++;
    return throwError(() => new TimeoutError());
  } };
  const result = await checkProvider(http, registry.get('openai'), async delay => backoffs.push(delay));
  assert.equal(requests, 2);
  assert.equal(backoffs.length, 1);
  assert.ok(backoffs[0] >= 500 && backoffs[0] < 750);
  assert.equal(result.status, 'unreachable');
  assert.equal(result.responseTimeMs, null);
});

test('HTTP 429 honors Retry-After without immediate retries', async () => {
  let requests = 0;
  const start = Date.now();
  const http = { get: () => {
    requests++;
    return throwError(() => new AxiosError('Rate limited', 'ERR_BAD_REQUEST', undefined, undefined,
      { status: 429, headers: { 'retry-after': '900' } }));
  } };
  const result = await checkProvider(http, registry.get('openai'));
  assert.equal(requests, 1);
  assert.equal(result.status, 'unreachable');
  assert.ok(result.retryAfter.getTime() >= start + 900_000);
  assert.equal(result.responseTimeMs, null);
});

test('unsupported providers do not get probed or recorded', async () => {
  const http = { get: () => assert.fail('unsupported provider must not be fetched') };
  assert.equal(await checkProvider(http, { id: 'unsupported-example', source: 'manual', unsupportedReason: 'No public feed' }), null);
});

test('scheduler clock uses the configured cadence and starts on the current UTC slot', t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1_800_023 });
  assert.equal(monitoringIntervalMs(), 300_000);
  assert.equal(monitoringIntervalMs('15'), 900_000);
  assert.equal(monitoringIntervalMs('1'), 300_000);
  assert.equal(monitoringIntervalMs('7.5'), 300_000);
  const calls = [];
  const intervalMs = monitoringIntervalMs('7');
  const scheduler = new AiStatusScheduler({ intervalMs, async checkAndStoreAll(slot) { calls.push(slot); } });
  // Mock timers use numeric handles, so provide the same unref method as Node's timer.
  const mockSetTimeout = global.setTimeout;
  const handles = new Map();
  t.mock.method(global, 'setTimeout', (callback, delay) => {
    const timer = { unref() {} };
    handles.set(timer, mockSetTimeout(callback, delay));
    return timer;
  });
  const mockClearTimeout = global.clearTimeout;
  t.mock.method(global, 'clearTimeout', timer => mockClearTimeout(handles.get(timer)));
  scheduler.onApplicationBootstrap();
  const slot = monitoringSlot(1_800_023, intervalMs);
  assert.deepEqual(calls, [slot]);
  t.mock.timers.tick(slot + intervalMs - Date.now());
  assert.deepEqual(calls, [slot, slot + intervalMs]);
  scheduler.onApplicationShutdown();
  t.mock.timers.tick(intervalMs);
  assert.equal(calls.length, 2);
});
