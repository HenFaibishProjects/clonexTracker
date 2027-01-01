const assert = require('node:assert/strict');
const { after, before, test } = require('node:test');
const { randomUUID } = require('node:crypto');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { DataSource, EntitySchema } = require('typeorm');
const { RadarDatabase } = require('../../../dist/ai-dev-radar/database/radar-database');
const { RADAR_ENTITIES } = require('../../../dist/ai-dev-radar/entities');

const port = Number(process.env.AI_RADAR_TEST_PG_PORT);
const options = { skip: !port && 'Set AI_RADAR_TEST_PG_PORT for a disposable local PostgreSQL server' };
const administrator = process.env.PGUSER ?? 'postgres';
const databaseName = `ai_dev_radar_test_${randomUUID().replaceAll('-', '')}`;
const emptyDatabaseName = `${databaseName.slice(0, 50)}_empty`;
const roles = ['ai_dev_radar_reader', 'ai_dev_radar_writer', 'ai_dev_radar_owner'];
const connections = [];
let server;
let admin;

async function open(username, database = databaseName, extra = {}) {
  const connection = await new DataSource({ type: 'postgres', host: '127.0.0.1', port, username, password: 'test-only',
    database, ...extra }).initialize();
  connections.push(connection);
  return connection;
}

function radar(username, access, database = databaseName) {
  const messages = [];
  const record = message => messages.push(message);
  const instance = new RadarDatabase(
    { status: 'ready', intervals: {}, database: { access, host: '127.0.0.1', port, username, password: 'test-only', database, tls: false } },
    { log: record, warn: record, error: record },
    { connectionTimeoutMilliseconds: 3_000, retryDelaysMilliseconds: [], cooldownMilliseconds: 60_000 },
  );
  return { instance, messages };
}

const denied = query => assert.rejects(query, { code: '42501' });
const readSchema = () => admin.query(`SELECT table_schema, table_name, column_name, data_type, is_nullable, column_default
  FROM information_schema.columns WHERE table_schema = 'ai_dev_radar' ORDER BY 1, 2, 3`);

if (!options.skip) {
  before(async () => {
    server = await open(administrator, 'postgres');
    const existing = await server.query('SELECT 1 FROM pg_roles WHERE rolname = ANY($1)', [roles]);
    assert.equal(existing.length, 0, 'Radar roles already exist. Use a disposable server.');
    await server.query(`CREATE DATABASE "${databaseName}"`);
    await server.query(`CREATE DATABASE "${emptyDatabaseName}"`);
    admin = await open(administrator);
    await admin.query('CREATE TABLE public.private_records (id integer, secret text)');
    await admin.query("INSERT INTO public.private_records VALUES (1, 'private')");
    for (const file of ['001-roles-and-schema.sql', '002-tables.sql']) {
      await admin.query(readFileSync(join(__dirname, '../migrations', file), 'utf8'));
    }
  });

  after(async () => {
    for (const connection of connections.filter(candidate => candidate !== server)) await connection.destroy();
    await server.query(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
    await server.query(`DROP DATABASE IF EXISTS "${emptyDatabaseName}" WITH (FORCE)`);
    for (const role of roles) await server.query(`DROP ROLE IF EXISTS ${role}`);
    await server.destroy();
  });
}

test('writer can change Radar data and the reader can only read it', options, async () => {
  const writer = await open('ai_dev_radar_writer');
  const reader = await open('ai_dev_radar_reader', databaseName, { poolSize: 1 });
  await writer.query(`INSERT INTO ai_dev_radar.releases (tool_id, external_id, title, published_at, source_url)
    VALUES ('cursor', 'entry-1', 'Example', now(), 'https://cursor.com/changelog')`);
  assert.equal((await reader.query('SELECT version FROM ai_dev_radar.releases'))[0].version, null);
  const change = "UPDATE ai_dev_radar.releases SET title = 'changed'";
  await assert.rejects(reader.query(change), { code: '25006' });
  await reader.query('SET default_transaction_read_only = off');
  await denied(reader.query(change));
  await denied(reader.query('DELETE FROM ai_dev_radar.releases'));
});

test('Radar roles cannot read private tables, change structure or gain privileges', options, async () => {
  for (const role of ['ai_dev_radar_writer', 'ai_dev_radar_reader']) {
    const connection = await open(role, databaseName, { poolSize: 1 });
    await connection.query('SET default_transaction_read_only = off');
    for (const statement of [
      'SELECT * FROM public.private_records', 'INSERT INTO public.private_records VALUES (2)',
      'CREATE TABLE ai_dev_radar.unexpected (id integer)', 'CREATE TABLE public.unexpected (id integer)',
      'DROP TABLE ai_dev_radar.issues', 'ALTER TABLE ai_dev_radar.issues ADD unexpected integer',
      'TRUNCATE ai_dev_radar.issues', 'SET ROLE ai_dev_radar_owner', `SET ROLE "${administrator}"`, 'CREATE SCHEMA unexpected',
    ]) await denied(connection.query(statement));
  }
});

test('entities match the reviewed migration', options, async () => {
  const comparison = await open(administrator, databaseName, { entities: RADAR_ENTITIES });
  const { upQueries } = await comparison.driver.createSchemaBuilder().log();
  assert.deepEqual(upQueries.map(({ query }) => query), []);
});

test('neither Radar nor the main schema synchronization changes Radar tables', options, async () => {
  const original = await readSchema();
  const existingEntity = new EntitySchema({ name: 'ExistingRecord', columns: { id: { type: Number, primary: true } } });
  await open(administrator, databaseName, { entities: [existingEntity], synchronize: true });
  const { instance } = radar('ai_dev_radar_writer', 'writer');
  assert.equal(await instance.connect(), true);
  assert.equal(instance.getDataSource().options.synchronize, false);
  await instance.stop();
  assert.deepEqual(await readSchema(), original);
});

test('unsafe or incomplete database access is rejected', options, async () => {
  const expectRejection = async (username, access, code, database) => {
    const { instance, messages } = radar(username, access, database);
    assert.equal(await instance.connect(), false);
    assert.equal(instance.getState(), 'unavailable');
    assert.match(messages.join(), new RegExp(code));
    await instance.stop();
  };
  await expectRejection(administrator, 'reader', 'ROLE_NOT_ISOLATED');
  await expectRejection('ai_dev_radar_writer', 'reader', 'READER_CAN_WRITE');
  await expectRejection('ai_dev_radar_reader', 'reader', 'SCHEMA_MISSING', emptyDatabaseName);
  await admin.query('GRANT SELECT (id) ON public.private_records TO ai_dev_radar_reader');
  await expectRejection('ai_dev_radar_reader', 'reader', 'ROLE_NOT_ISOLATED');
  await admin.query('REVOKE SELECT (id) ON public.private_records FROM ai_dev_radar_reader');
  await admin.query('GRANT ai_dev_radar_owner TO ai_dev_radar_writer');
  await expectRejection('ai_dev_radar_writer', 'writer', 'ROLE_NOT_ISOLATED');
  await admin.query('REVOKE ai_dev_radar_owner FROM ai_dev_radar_writer');
});

test('simultaneous health checks share one query', options, async t => {
  const { instance } = radar('ai_dev_radar_reader', 'reader');
  assert.equal(await instance.connect(), true);
  const query = t.mock.method(instance.getDataSource(), 'query');
  const results = await Promise.all(Array.from({ length: 20 }, () => instance.isReachable()));
  assert.ok(results.every(Boolean));
  assert.equal(query.mock.callCount(), 1);
  assert.equal(await instance.isReachable(), true);
  assert.equal(query.mock.callCount(), 2);
  await instance.stop();
});

test('the pool stays small and recovers after the server closes its connections', options, async () => {
  const { instance } = radar('ai_dev_radar_reader', 'reader');
  assert.equal(await instance.connect(), true);
  await Promise.all(Array.from({ length: 10 }, () => instance.getDataSource().query('SELECT pg_sleep(0.05)')));
  const countConnections = `SELECT count(*)::integer AS count FROM pg_stat_activity
    WHERE application_name = 'ai-dev-radar-reader' AND datname = current_database()`;
  const [{ count }] = await admin.query(countConnections);
  assert.ok(count > 0 && count <= 3, `${count} connections`);
  await admin.query(`SELECT pg_terminate_backend(pid) FROM pg_stat_activity
    WHERE application_name = 'ai-dev-radar-reader' AND datname = current_database()`);
  await new Promise(resolve => setTimeout(resolve, 200));
  assert.equal(await instance.isReachable(), true);
  await instance.stop();
  assert.equal(await instance.isReachable(), false);
});
