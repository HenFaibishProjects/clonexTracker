const assert = require('node:assert/strict');
const { test } = require('node:test');
const { readRadarConfiguration } = require('../../../dist/ai-dev-radar/configuration/radar-configuration');
const { createCollectionPlan } = require('../../../dist/ai-dev-radar/collectors/collection-plan');
const { readCollectorConfiguration } = require('../../../dist/ai-dev-radar/configuration/collector-configuration');
const {
  RADAR_TOOLS, describeCoverage, findEnabledTools, parseReleaseTag,
} = require('../../../dist/ai-dev-radar/configuration/provider-registry');

const url = 'postgresql://ai_dev_radar_reader:test-only@127.0.0.1:5432/radar';
const environment = values => ({ AI_RADAR_ENABLED: 'true', AI_RADAR_READER_DATABASE_URL: url, ...values });
const tool = id => RADAR_TOOLS.find(candidate => candidate.id === id);
const releaseSource = id => tool(id).sources.find(source => source.type === 'github_releases');

test('Radar is disabled unless explicitly enabled', () => {
  for (const value of [undefined, '', 'false']) {
    assert.deepEqual(readRadarConfiguration({ AI_RADAR_ENABLED: value, AI_RADAR_READER_DATABASE_URL: 'broken' }, 'reader'),
      { status: 'disabled' });
  }
  assert.equal(readRadarConfiguration({ AI_RADAR_ENABLED: 'yes' }, 'reader').status, 'invalid');
});

test('suggested intervals are defaults and each can be configured', () => {
  assert.deepEqual(readRadarConfiguration(environment(), 'reader').intervals, {
    releases: 30, newIssues: 60, issueUpdates: 60, serviceStatus: 10, changelogs: 60, reconciliation: 1440,
  });
  const changed = readRadarConfiguration(environment({ AI_RADAR_SERVICE_STATUS_INTERVAL_MINUTES: '5' }), 'reader');
  assert.equal(changed.intervals.serviceStatus, 5);
  assert.equal(changed.intervals.releases, 30);
});

test('invalid settings are reported without revealing their values', () => {
  const secret = 'do-not-print';
  const invalidUrls = [undefined, 'not a url', `mysql://user:${secret}@host/radar`, `postgresql://user@host/radar`,
    `postgresql://user:${secret}@host/`, `postgresql://user:${secret}@host/radar?sslmode=disable`,
    `postgresql://user:%E0%A4%A@host/radar`];
  for (const value of invalidUrls) {
    const result = readRadarConfiguration(environment({ AI_RADAR_READER_DATABASE_URL: value }), 'reader');
    assert.equal(result.status, 'invalid', String(value));
    assert.ok(!result.problems.join().includes(secret));
  }
  for (const value of ['0', '4', '5.5', 'often', '10081']) {
    assert.equal(readRadarConfiguration(environment({ AI_RADAR_RELEASES_INTERVAL_MINUTES: value }), 'reader').status, 'invalid');
  }
});

test('the main application database user is refused', () => {
  const result = readRadarConfiguration(environment({ DB_USERNAME: 'ai_dev_radar_reader' }), 'reader');
  assert.equal(result.status, 'invalid');
});

test('reader and writer use separate settings, and the reader does not need writer credentials', () => {
  assert.equal(readRadarConfiguration(environment(), 'reader').status, 'ready');
  const writer = readRadarConfiguration(environment(), 'writer');
  assert.equal(writer.status, 'invalid');
  assert.match(writer.problems.join(), /AI_RADAR_WRITER_DATABASE_URL/);
});

test('remote connections always verify TLS certificates', () => {
  assert.equal(readRadarConfiguration(environment(), 'reader').database.tls, false);
  const remote = environment({ AI_RADAR_READER_DATABASE_URL: 'postgresql://user:test-only@db.example.com/radar' });
  assert.deepEqual(readRadarConfiguration(remote, 'reader').database.tls,
    { host: 'db.example.com', rejectUnauthorized: true });
  const withAuthority = readRadarConfiguration({ ...remote, AI_RADAR_DATABASE_CA_CERTIFICATE: 'line1\\nline2' }, 'reader');
  assert.equal(withAuthority.database.tls.ca, 'line1\nline2');
});

test('registry contains exactly the approved tools and permitted HTTPS sources', () => {
  assert.deepEqual(findEnabledTools().map(({ id }) => id), ['claude-code', 'openai-codex', 'github-copilot', 'cursor',
    'google-antigravity', 'gemini-cli', 'cline']);
  for (const { id, sources } of RADAR_TOOLS) {
    assert.equal(new Set(sources.map(({ type }) => type)).size, sources.length, `${id} has duplicate source types`);
    for (const source of sources.filter(({ url: address }) => address)) {
      const address = new URL(source.url);
      assert.equal(address.protocol, 'https:');
      assert.notEqual(address.hostname, 'forum.cursor.com');
    }
  }
  assert.deepEqual(findEnabledTools([{ ...tool('cline'), isEnabled: false }, tool('cursor')]).map(({ id }) => id), ['cursor']);
});

test('coverage exposes missing sources instead of implying zero reports', () => {
  assert.deepEqual(describeCoverage(tool('cursor')),
    { releases: 'changelog_only', prereleases: 'unavailable', issues: 'unavailable', serviceStatus: 'unavailable' });
  assert.match(tool('cursor').notice, /not available.*does not indicate stability/);
  assert.equal(describeCoverage(tool('google-antigravity')).serviceStatus, 'unavailable');
  assert.equal(describeCoverage(tool('openai-codex')).prereleases, 'versioned');
});

test('release tags separate stable, pre-release and unrelated products', () => {
  const cases = [
    ['claude-code', 'v2.1.358', '2.1.358', false],
    ['openai-codex', 'rust-v0.180.0', '0.180.0', false],
    ['openai-codex', 'rust-v0.181.0-alpha.34', '0.181.0-alpha.34', true],
    ['openai-codex', 'rust-v0.159.0-alpha.12.1', '0.159.0-alpha.12.1', true],
    ['github-copilot', 'v1.0.130-9', '1.0.130-9', true],
    ['google-antigravity', '1.6.7', '1.6.7', false],
    ['gemini-cli', 'v0.75.0-preview.1', '0.75.0-preview.1', true],
    ['gemini-cli', 'v0.76.0-nightly.20270101.g4b0312ccb', '0.76.0-nightly.20270101.g4b0312ccb', true],
    ['cline', 'v4.1.30', '4.1.30', false],
  ];
  for (const [id, tag, version, isPrerelease] of cases) {
    assert.deepEqual(parseReleaseTag(releaseSource(id), tag), { version, isPrerelease }, tag);
  }
  for (const tag of ['cli-v3.0.77', 'desktop-v0.0.52', 'sdk/sdk/v0.2.3', 'v4.1']) {
    assert.equal(parseReleaseTag(releaseSource('cline'), tag), null, tag);
  }
});

test('the collector needs writer access, and GitHub access must be chosen explicitly', () => {
  const collector = values => readCollectorConfiguration({
    AI_RADAR_ENABLED: 'true', AI_RADAR_WRITER_DATABASE_URL: url.replace('reader', 'writer'), ...values,
  });
  const token = 'github_pat_0123456789abcdef';
  assert.deepEqual(readCollectorConfiguration({}), { status: 'disabled' });
  assert.equal(readCollectorConfiguration(environment()).status, 'invalid');
  assert.deepEqual(collector().github, { status: 'missing' });
  assert.deepEqual(collector({ AI_RADAR_GITHUB_ALLOW_UNAUTHENTICATED: 'true' }).github, { status: 'unauthenticated' });
  assert.deepEqual(collector({ AI_RADAR_GITHUB_TOKEN: token }).github, { status: 'token', token });
  const invalid = collector({ AI_RADAR_GITHUB_TOKEN: `${token}\nX-Other: 1` });
  assert.equal(invalid.status, 'invalid');
  assert.ok(!invalid.problems.join().includes(token));
});

test('status sources without verified access are never collected or shown as covered', () => {
  const verified = RADAR_TOOLS.filter(candidate => describeCoverage(candidate).serviceStatus === 'official').map(({ id }) => id);
  assert.deepEqual(verified, ['claude-code', 'github-copilot']);
  const planned = createCollectionPlan(RADAR_TOOLS, readRadarConfiguration(environment(), 'reader').intervals, null)
    .filter(({ sourceType }) => sourceType === 'service_status').map(({ toolId }) => toolId);
  assert.deepEqual(planned, ['claude-code', 'github-copilot']);
});
