const assert = require('node:assert/strict');
const { test } = require('node:test');
const { createServer } = require('node:http');
const { gzipSync } = require('node:zlib');
const { RateLimitGate, readRetryAfter } = require('../../../dist/ai-dev-radar/http/rate-limit-gate');
const { RadarHttpClient } = require('../../../dist/ai-dev-radar/http/radar-http-client');
const { createClient, memoryStore, recordingLogger } = require('./support/fake-sources.cjs');

const token = 'github_pat_never_in_logs';
const start = Date.parse('2027-01-01T10:00:00Z');
const githubHeaders = (remaining, limit = 5_000, resetAt = start + 1_800_000) => ({
  'x-ratelimit-remaining': String(remaining), 'x-ratelimit-limit': String(limit), 'x-ratelimit-reset': String(resetAt / 1_000),
});
const github = (path = '/repos/example/example/issues', extra = {}) => ({
  url: `https://api.github.com${path}`, allowedHosts: ['api.github.com'], accept: 'application/json',
  signal: new AbortController().signal, ...extra,
});
const deferredUntil = time => error => error.code === 'RATE_LIMIT_WAIT' && error.retryAt.getTime() === time;

async function withServer(handler, verify, policy = {}) {
  const requests = [];
  const server = createServer((request, response) => {
    requests.push(request);
    handler(request, response);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const host = `127.0.0.1:${server.address().port}`;
  const client = new RadarHttpClient(new RateLimitGate(memoryStore(), recordingLogger()), token, {
    protocol: 'http:', timeoutMilliseconds: 300, maximumBytes: 2_000, maximumRedirects: 2, retryDelaysMilliseconds: [], ...policy,
  });
  const get = (path, extra = {}) => client.get({
    url: `http://${host}${path}`, allowedHosts: [host], accept: 'text/plain', signal: new AbortController().signal, ...extra,
  });
  try {
    await verify({ get, host, requests });
  } finally {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
}

test('requests are limited by host, redirects, size and time', async () => {
  await withServer((request, response) => {
    if (request.url === '/ok') return response.end('body');
    if (request.url === '/same-host') return response.writeHead(302, { Location: '/ok' }).end();
    if (request.url === '/loop') return response.writeHead(302, { Location: '/loop' }).end();
    if (request.url === '/other-host') return response.writeHead(302, { Location: 'http://localhost:1/private' }).end();
    if (request.url === '/large') return response.end('x'.repeat(3_000));
    if (request.url === '/compressed') {
      return response.writeHead(200, { 'Content-Encoding': 'gzip' }).end(gzipSync('x'.repeat(100_000)));
    }
    response.write('partial');
  }, async ({ get, requests }) => {
    assert.equal((await get('/ok')).body, 'body');
    assert.equal((await get('/same-host')).body, 'body');
    await assert.rejects(get('/loop'), { code: 'TOO_MANY_REDIRECTS' });
    await assert.rejects(get('/other-host'), { code: 'REDIRECT_REFUSED' });
    await assert.rejects(get('/large'), { code: 'RESPONSE_TOO_LARGE' });
    await assert.rejects(get('/compressed'), { code: 'RESPONSE_TOO_LARGE' });
    await assert.rejects(get('/never-ends'), { code: 'REQUEST_TIMED_OUT' });
    const sentCount = requests.length;
    await assert.rejects(get('/ok', { allowedHosts: ['cursor.com'] }), { code: 'HOST_REFUSED' });
    assert.equal(requests.length, sentCount);
    assert.ok(requests.every(({ headers }) => headers.authorization === undefined), 'token sent to another host');
  });
});

test('aborting a collector ends its request', async () => {
  await withServer(() => {}, async ({ get }) => {
    const controller = new AbortController();
    const request = get('/silent', { signal: controller.signal });
    setTimeout(() => controller.abort(Object.assign(new Error('stop'), { code: 'INTERRUPTED' })), 20);
    await assert.rejects(request, { code: 'INTERRUPTED' });
  }, { timeoutMilliseconds: 5_000, retryDelaysMilliseconds: [5_000] });
});

test('temporary failures are retried a limited number of times, and permanent failures are not', async () => {
  const statuses = { '/recovers': [503, 502, 200], '/down': [500, 500, 500, 200], '/missing': [404, 200], '/busy': [503, 200] };
  const { client, requests } = createClient({
    respond: ({ url }) => {
      const status = statuses[url.pathname].shift();
      return { status, body: 'ok', headers: url.pathname === '/busy' ? { 'retry-after': '120' } : {} };
    },
  });
  const count = path => requests.filter(({ url }) => url.pathname === path).length;
  assert.equal((await client.get(github('/recovers'))).status, 'ok');
  await assert.rejects(client.get(github('/down')), { code: 'HTTP_500' });
  await assert.rejects(client.get(github('/missing')), { code: 'HTTP_404' });
  await assert.rejects(client.get(github('/busy')), error => error.code === 'HTTP_503' && error.retryAt > new Date());
  assert.deepEqual(['/recovers', '/down', '/missing', '/busy'].map(count), [3, 3, 1, 1]);
});

test('ETags avoid downloading unchanged data', async () => {
  const { client, requests } = createClient({
    respond: ({ headers }) => headers['If-None-Match'] === '"one"'
      ? { status: 304 } : { body: 'data', headers: { etag: '"one"' } },
  });
  const first = await client.get(github());
  assert.deepEqual(first, { status: 'ok', body: 'data', etag: '"one"' });
  assert.deepEqual(await client.get(github(undefined, { etag: first.etag })), { status: 'not_modified' });
  assert.equal(requests[0].headers['If-None-Match'], undefined);
});

test('the token is sent only to GitHub and never logged', async () => {
  const { client, requests, logger } = createClient({ token, respond: () => ({ status: 429 }) });
  await assert.rejects(client.get(github()), error => !JSON.stringify(error).includes(token) && !error.stack.includes(token));
  await assert.rejects(client.get({ ...github(), url: 'https://registry.npmjs.org/x', allowedHosts: ['registry.npmjs.org'] }));
  assert.equal(requests[0].headers.Authorization, `Bearer ${token}`);
  assert.equal(requests[1].headers.Authorization, undefined);
  assert.ok(!logger.messages.join().includes(token));
});

test('Retry-After accepts seconds and dates, and is capped', () => {
  assert.equal(readRetryAfter('90', start).getTime(), start + 90_000);
  assert.equal(readRetryAfter('Fri, 01 Jan 2027 10:05:00 GMT', start).getTime(), start + 300_000);
  assert.equal(readRetryAfter('99999999', start).getTime(), start + 86_400_000);
  for (const value of [undefined, '', '0', 'soon', 'Fri, 01 Jan 2021 10:05:00 GMT']) assert.equal(readRetryAfter(value, start), null);
});

test('limits use Retry-After, then the reset time, then an increasing wait', async () => {
  let now = start;
  let response;
  const { client, requests } = createClient({ now: () => now, respond: () => response });
  const expectWait = async (nextResponse, until) => {
    response = nextResponse;
    await assert.rejects(client.get(github()), deferredUntil(until));
  };
  await expectWait({ status: 403, headers: { ...githubHeaders(0), 'retry-after': '30' } }, start + 30_000);
  now = start + 30_000;
  await expectWait({ status: 403, headers: githubHeaders(0) }, start + 1_800_000);
  now = start + 1_800_000;
  response = { body: 'ok' };
  assert.equal((await client.get(github())).status, 'ok');
  const secondary = { status: 403, body: 'You have exceeded a secondary rate limit.' };
  for (const minutes of [1, 2, 4]) {
    const until = now + minutes * 60_000;
    await expectWait(secondary, until);
    now = until;
  }
  assert.equal(requests.length, 6);
  response = { status: 403, body: 'Repository access blocked' };
  await assert.rejects(client.get(github()), { code: 'HTTP_403' });
});

test('a waiting period stops requests from every source of the host, including after a restart', async () => {
  let now = start;
  const store = memoryStore();
  const limited = createClient({ now: () => now, store, respond: () => ({ status: 429, headers: { 'retry-after': '600' } }) });
  await assert.rejects(limited.client.get(github('/repos/first/first/issues')), deferredUntil(start + 600_000));
  await assert.rejects(limited.client.get(github('/repos/second/second/issues')), deferredUntil(start + 600_000));
  await assert.rejects(limited.client.get(github('/search/issues')), deferredUntil(start + 600_000));
  assert.equal(limited.requests.length, 1);

  const restarted = createClient({ now: () => now, store, respond: () => ({ body: 'ok' }) });
  await restarted.client.gate.load();
  await assert.rejects(restarted.client.get(github()), deferredUntil(start + 600_000));
  assert.equal(restarted.requests.length, 0);
  now = start + 600_000;
  assert.equal((await restarted.client.get(github())).status, 'ok');
  assert.equal(store.waits.get('api.github.com').consecutiveLimits, 0);
});

test('optional work stops below 20% of the allowance, and all work stops at zero', async () => {
  let remaining = 1_000;
  const { client, requests, logger } = createClient({
    now: () => start, respond: () => ({ body: 'ok', headers: githubHeaders(remaining--) }),
  });
  await client.get(github());
  await client.get(github(undefined, { isOptional: true }));
  await assert.rejects(client.get(github(undefined, { isOptional: true })), deferredUntil(start + 1_800_000));
  await client.get(github());
  assert.equal(requests.length, 3);
  assert.equal(logger.messages.filter(message => message.includes('999 of 5000')).length, 1);
  remaining = 0;
  await client.get(github());
  await assert.rejects(client.get(github()), deferredUntil(start + 1_800_000));
});
