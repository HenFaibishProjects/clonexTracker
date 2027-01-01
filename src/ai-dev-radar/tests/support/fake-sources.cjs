const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { RateLimitGate } = require('../../../../dist/ai-dev-radar/http/rate-limit-gate');
const { RadarHttpClient } = require('../../../../dist/ai-dev-radar/http/radar-http-client');

const readFixture = name => readFileSync(join(__dirname, '../fixtures', name), 'utf8');
const readJsonFixture = name => JSON.parse(readFixture(name));

function recordingLogger() {
  const messages = [];
  const record = message => messages.push(message);
  return { messages, log: record, warn: record, error: record };
}

function memoryStore(waits = new Map()) {
  return {
    waits,
    readWaits: async () => [...waits.values()],
    saveWait: async wait => { waits.set(wait.scope, wait); },
  };
}

function createClient({ respond, store = memoryStore(), logger = recordingLogger(), token = null, now = Date.now, policy }) {
  const requests = [];
  const client = new RadarHttpClient(new RateLimitGate(store, logger, now), token, {
    protocol: 'https:', timeoutMilliseconds: 5_000, maximumBytes: 1_000_000, maximumRedirects: 2,
    retryDelaysMilliseconds: [1, 1], ...policy,
  });
  client.http.defaults.adapter = async config => {
    const request = { url: new URL(config.url), headers: { ...config.headers }, signal: config.signal };
    requests.push(request);
    const { status = 200, headers = {}, body = '' } = await respond(request);
    return { status, headers, data: typeof body === 'string' ? body : JSON.stringify(body), statusText: '', config };
  };
  return { client, requests, logger, store };
}

module.exports = { createClient, memoryStore, readFixture, readJsonFixture, recordingLogger };
