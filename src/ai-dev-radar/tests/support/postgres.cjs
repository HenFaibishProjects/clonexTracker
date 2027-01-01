const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { DataSource } = require('typeorm');

const TEST_LOCK = 7_240_118;
const roles = ['ai_dev_radar_reader', 'ai_dev_radar_writer', 'ai_dev_radar_owner'];
const port = Number(process.env.AI_RADAR_TEST_PG_PORT);
const administrator = process.env.PGUSER ?? 'postgres';
const options = { skip: !port && 'Set AI_RADAR_TEST_PG_PORT for a disposable local PostgreSQL server' };

function connect(username, database, extra = {}) {
  return new DataSource({ type: 'postgres', host: '127.0.0.1', port, username, password: 'test-only', database, ...extra })
    .initialize();
}

// Radar roles belong to the whole server, so test files that create them take turns.
async function connectToServer() {
  const server = await connect(administrator, 'postgres', { poolSize: 1, extra: { idleTimeoutMillis: 0 } });
  await server.query('SELECT pg_advisory_lock($1)', [TEST_LOCK]);
  const existing = await server.query('SELECT 1 FROM pg_roles WHERE rolname = ANY($1)', [roles]);
  assert.equal(existing.length, 0, 'Radar roles already exist. Use a disposable server.');
  return server;
}

async function applyMigrations(admin) {
  for (const file of ['001-roles-and-schema.sql', '002-tables.sql']) {
    await admin.query(readFileSync(join(__dirname, '../../migrations', file), 'utf8'));
  }
}

async function createRadarDatabase() {
  const name = `ai_dev_radar_test_${randomUUID().replaceAll('-', '')}`;
  const server = await connectToServer();
  await server.query(`CREATE DATABASE "${name}"`);
  const admin = await connect(administrator, name);
  await applyMigrations(admin);
  const close = async () => {
    await admin.destroy();
    await server.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
    for (const role of roles) await server.query(`DROP ROLE IF EXISTS ${role}`);
    await server.destroy();
  };
  return { name, admin, close };
}

module.exports = { administrator, applyMigrations, connect, connectToServer, createRadarDatabase, options, port, roles };
