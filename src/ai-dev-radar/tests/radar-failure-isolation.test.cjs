const assert = require('node:assert/strict');
const { test } = require('node:test');
const { createServer } = require('node:net');
const { readdirSync, readFileSync } = require('node:fs');
const { join } = require('node:path');
const { Controller, Get, Module } = require('@nestjs/common');
const { NestFactory } = require('@nestjs/core');
const { AiDevRadarModule } = require('../../../dist/ai-dev-radar/ai-dev-radar.module');
const { RadarDatabase } = require('../../../dist/ai-dev-radar/database/radar-database');
const { RadarCollectorRunner } = require('../../../dist/ai-dev-radar/collectors/radar-collector-runner');

const secret = 'never-in-logs';
const quickPolicy = { connectionTimeoutMilliseconds: 150, retryDelaysMilliseconds: [10, 10], cooldownMilliseconds: 60_000 };

class ExistingController { read() { return { status: 'ok' }; } }
Controller('existing')(ExistingController);
Get()(ExistingController.prototype, 'read', Object.getOwnPropertyDescriptor(ExistingController.prototype, 'read'));
class ExistingApplication {}
Module({ imports: [AiDevRadarModule], controllers: [ExistingController] })(ExistingApplication);

function recordingLogger() {
  const messages = [];
  const record = message => messages.push(message);
  return { messages, log: record, warn: record, error: record };
}

function readyConfiguration(port) {
  return {
    status: 'ready', intervals: {},
    database: { access: 'reader', host: '127.0.0.1', port, username: 'reader', password: secret, database: 'radar', tls: false },
  };
}

async function listen(onConnection) {
  const sockets = new Set();
  const server = createServer(socket => {
    sockets.add(socket);
    socket.on('error', () => {}).on('close', () => sockets.delete(socket));
    onConnection(socket);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return { port: server.address().port, close: () => { sockets.forEach(socket => socket.destroy()); server.close(); } };
}

async function withApplication(environment, verify) {
  const names = ['AI_RADAR_ENABLED', 'AI_RADAR_READER_DATABASE_URL'];
  const previous = names.map(name => [name, process.env[name]]);
  names.forEach(name => { delete process.env[name]; });
  Object.assign(process.env, environment);
  let application;
  try {
    application = await NestFactory.create(ExistingApplication, { logger: false, abortOnError: false });
    application.setGlobalPrefix('api');
    await application.listen(0, '127.0.0.1');
    await verify(await application.getUrl());
  } finally {
    await application?.close();
    for (const [name, value] of previous) value === undefined ? delete process.env[name] : process.env[name] = value;
  }
}

test('the existing application starts and responds for every Radar failure', async t => {
  const silentServer = await listen(() => {});
  const droppingServer = await listen(socket => socket.destroy());
  t.after(() => { silentServer.close(); droppingServer.close(); });
  const databaseUrl = port => `postgresql://reader:${secret}@127.0.0.1:${port}/radar`;
  const scenarios = [
    ['disabled by default', {}, ['disabled']],
    ['disabled with a broken URL', { AI_RADAR_ENABLED: 'false', AI_RADAR_READER_DATABASE_URL: '%' }, ['disabled']],
    ['missing URL', { AI_RADAR_ENABLED: 'true' }, ['misconfigured']],
    ['malformed URL', { AI_RADAR_ENABLED: 'true', AI_RADAR_READER_DATABASE_URL: 'postgresql://%' }, ['misconfigured']],
    ['refused connection', { AI_RADAR_ENABLED: 'true', AI_RADAR_READER_DATABASE_URL: databaseUrl(1) }, ['connecting', 'unavailable']],
    ['silent server', { AI_RADAR_ENABLED: 'true', AI_RADAR_READER_DATABASE_URL: databaseUrl(silentServer.port) }, ['connecting']],
    ['dropped connection', { AI_RADAR_ENABLED: 'true', AI_RADAR_READER_DATABASE_URL: databaseUrl(droppingServer.port) }, ['connecting', 'unavailable']],
  ];
  for (const [name, environment, expectedStates] of scenarios) {
    await withApplication(environment, async url => {
      const existing = await fetch(`${url}/api/existing`);
      assert.deepEqual([existing.status, await existing.json()], [200, { status: 'ok' }], name);
      const health = await fetch(`${url}/api/ai-dev-radar/health`);
      const body = await health.text();
      assert.equal(health.status, 200, name);
      assert.ok(expectedStates.includes(JSON.parse(body).status), `${name}: ${body}`);
      assert.deepEqual(Object.keys(JSON.parse(body)).sort(), ['checkedAt', 'status']);
      assert.ok(!body.includes(secret) && !body.includes('127.0.0.1'));
      for (const path of ['overview', 'timeline', 'tools/cline/issues']) {
        const unavailable = await fetch(`${url}/api/ai-dev-radar/${path}`);
        assert.deepEqual([unavailable.status, (await unavailable.json()).code], [503, 'RADAR_UNAVAILABLE'], `${name}: ${path}`);
      }
    });
  }
});

test('Radar exposes only read-only routes', async () => {
  await withApplication({}, async url => {
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
      for (const path of ['health', 'overview', 'timeline', 'tools/cline/releases']) {
        assert.equal((await fetch(`${url}/api/ai-dev-radar/${path}`, { method })).status, 404, `${method} ${path}`);
      }
    }
    for (const path of ['', '/users', '/tools', '/health/details']) {
      assert.equal((await fetch(`${url}/api/ai-dev-radar${path}`)).status, 404, path);
    }
  });
});

test('connection attempts are bounded in number and time, and logs hide credentials', async t => {
  let connections = 0;
  const server = await listen(() => { connections++; });
  t.after(server.close);
  const logger = recordingLogger();
  const database = new RadarDatabase(readyConfiguration(server.port), logger, quickPolicy);
  const startedAt = performance.now();
  assert.equal(await database.connect(), false);
  assert.ok(performance.now() - startedAt < 2_000);
  assert.equal(connections, 3);
  assert.equal(database.getState(), 'unavailable');
  assert.equal(database.getDataSource(), null);
  assert.equal(logger.messages.length, 3);
  assert.ok(!logger.messages.join().includes(secret));
  await database.stop();
});

test('background reconnection waits for the cooldown', async t => {
  let connections = 0;
  const server = await listen(socket => { connections++; socket.destroy(); });
  t.after(server.close);
  const database = new RadarDatabase(readyConfiguration(server.port), recordingLogger(),
    { ...quickPolicy, retryDelaysMilliseconds: [], cooldownMilliseconds: 200 });
  database.startInBackground();
  await new Promise(resolve => setTimeout(resolve, 100));
  assert.equal(connections, 1);
  await new Promise(resolve => setTimeout(resolve, 200));
  assert.equal(connections, 2);
  await database.stop();
  await new Promise(resolve => setTimeout(resolve, 300));
  assert.equal(connections, 2);
});

test('stopping during a retry ends promptly', async () => {
  const database = new RadarDatabase(readyConfiguration(1), recordingLogger(),
    { ...quickPolicy, retryDelaysMilliseconds: [30_000] });
  const connecting = database.connect();
  await new Promise(resolve => setTimeout(resolve, 100));
  const startedAt = performance.now();
  await database.stop();
  assert.equal(await connecting, false);
  assert.ok(performance.now() - startedAt < 1_000);
});

test('one failing or stuck collector cannot stop the others or the process', async () => {
  const completed = [];
  const collector = (toolId, collect) => ({ toolId, job: 'releases', sourceType: 'github_releases', collect });
  const collectorLimits = { collectorMilliseconds: 50, abortGraceMilliseconds: 50, runMilliseconds: 5_000 };
  const logger = recordingLogger();
  const results = await new RadarCollectorRunner(logger, collectorLimits).runAll([
    collector('synchronous', () => { throw new Error(secret); }),
    collector('rejected', async () => { throw new Error(secret); }),
    collector('stuck', () => new Promise(() => {})),
    collector('rejected-after-timeout', signal => new Promise((resolve, reject) => {
      signal.addEventListener('abort', () => reject(new Error(secret)));
    })),
    collector('healthy', async () => { completed.push('healthy'); return 'succeeded'; }),
  ]);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(results.map(({ outcome }) => outcome), ['failed', 'failed', 'timed_out', 'timed_out', 'succeeded']);
  assert.deepEqual(completed, ['healthy']);
  assert.ok(!logger.messages.join().includes(secret));
});

test('Radar code has no dependency on other application modules', () => {
  const root = join(__dirname, '..');
  const files = readdirSync(root, { recursive: true }).filter(file => file.endsWith('.ts'));
  for (const file of files) {
    const depth = file.split(/[\\/]/).length - 1;
    for (const [, path] of readFileSync(join(root, file), 'utf8').matchAll(/from '(\.[^']+)'/g)) {
      const parents = path.match(/\.\.\//g)?.length ?? 0;
      assert.ok(parents <= depth, `${file} imports ${path}`);
    }
  }
  for (const directory of ['collect.ts', 'collectors', 'configuration', 'database', 'http', 'mappers', 'parsers', 'radar-', 'repositories', 'signals']) {
    for (const file of files.filter(candidate => candidate.startsWith(directory))) {
      assert.doesNotMatch(readFileSync(join(root, file), 'utf8'), /@nestjs/, `${file} must run without NestJS`);
    }
  }
});
