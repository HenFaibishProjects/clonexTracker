const assert = require('node:assert/strict');
const { test } = require('node:test');
const { RADAR_TOOLS } = require('../../../dist/ai-dev-radar/configuration/provider-registry');
const { ChangelogEntryMapper } = require('../../../dist/ai-dev-radar/mappers/changelog-entry.mapper');
const { cleanText } = require('../../../dist/ai-dev-radar/mappers/external-text');
const { GithubIssueMapper } = require('../../../dist/ai-dev-radar/mappers/github-issue.mapper');
const { GithubReleaseMapper } = require('../../../dist/ai-dev-radar/mappers/github-release.mapper');
const { ServiceStatusMapper } = require('../../../dist/ai-dev-radar/mappers/service-status.mapper');
const { findFixedIssueNumbers } = require('../../../dist/ai-dev-radar/parsers/fix-reference-parser');
const { parseRss } = require('../../../dist/ai-dev-radar/parsers/rss-parser');
const { readFixture, readJsonFixture } = require('./support/fake-sources.cjs');

const source = (toolId, type) => RADAR_TOOLS.find(({ id }) => id === toolId).sources.find(candidate => candidate.type === type);
const releases = readJsonFixture('github-releases.json');
const issues = readJsonFixture('github-issues.json');
const statuses = readJsonFixture('service-status.json');
const convertRelease = (toolId, release) => new GithubReleaseMapper().convert(toolId, source(toolId, 'github_releases'), release);
const convertIssue = (toolId, issue) => {
  const mapper = new GithubIssueMapper();
  return mapper.convert(toolId, source(toolId, 'github_issues').rules, mapper.parse(issue));
};

test('recorded releases keep stable, pre-release and unrelated products apart', () => {
  const summarize = toolId => releases[toolId].map(release => convertRelease(toolId, release))
    .filter(Boolean).map(({ version, isPrerelease }) => [version, isPrerelease]);
  assert.deepEqual(summarize('claude-code'), [['2.1.358', false]]);
  assert.deepEqual(summarize('openai-codex'),
    [['0.181.0-alpha.34', true], ['0.180.0', false], ['0.180.0-alpha.5.1', true]]);
  assert.deepEqual(summarize('github-copilot'), [['1.0.130-9', true], ['1.0.129', false]]);
  assert.deepEqual(summarize('gemini-cli'),
    [['0.76.0-nightly.20270101.g4b0312ccb', true], ['0.75.0-preview.1', true], ['0.74.1', false]]);
  assert.deepEqual(summarize('cline'), [['4.1.30', false]]);
});

test('a release marked as pre-release by GitHub is never stable', () => {
  const [release] = releases['claude-code'];
  assert.equal(convertRelease('claude-code', { ...release, prerelease: true }).isPrerelease, true);
  assert.equal(convertRelease('claude-code', { ...release, draft: true }), null);
  assert.equal(convertRelease('claude-code', { ...release, published_at: null }), null);
  assert.equal(convertRelease('claude-code', { ...release, html_url: 'https://github.com.example.org/x' }), null);
  assert.equal(new GithubReleaseMapper().parse({ ...release, draft: undefined }), null);
});

test('issues are classified only from mapped labels, types and template headings', () => {
  const kinds = toolId => issues[toolId].map(issue => convertIssue(toolId, issue)).filter(Boolean)
    .map(({ issueNumber, kind, classificationRule }) => [issueNumber, kind, classificationRule]);
  assert.deepEqual(kinds('claude-code'), [
    [121990, 'other', 'none'], [121989, 'bug', 'label:bug'], [99378, 'regression', 'label:regression'],
    [117855, 'other', 'none'], [11455, 'other', 'none'], [102643, 'bug', 'label:bug'],
  ]);
  assert.ok(kinds('github-copilot').some(([, , rule]) => rule === 'type:Bug'));
  assert.equal(kinds('github-copilot').some(([number]) => number === 3473), false, 'pull request was not ignored');
  const template = { ...issues.cline[2], labels: [], body: '### Cline Version\n\n### What happened?\r\nText' };
  assert.equal(convertIssue('cline', template).classificationRule, 'template:What happened?');
  assert.equal(convertIssue('cline', { ...template, body: 'What happened? regression in 4.1.30' }).kind, 'other');
});

test('stored issues contain no author, body or comment data', () => {
  const issue = { ...issues['claude-code'][1], user: { login: 'someone' }, body: 'private text', comments: 4 };
  const record = convertIssue('claude-code', issue);
  assert.ok(!/someone|private text/.test(JSON.stringify(record)));
  assert.equal(convertIssue('claude-code', { ...issue, state_reason: 'duplicate' }).isDuplicate, true);
  assert.equal(new GithubIssueMapper().parse({ ...issue, updated_at: 'yesterday' }), null);
});

test('recorded changelogs are filtered, dated and never receive a version', () => {
  const convert = (toolId, file) => {
    const changelog = source(toolId, 'rss_changelog');
    return parseRss(readFixture(file)).filter(({ categories }) => !changelog.category || categories.includes(changelog.category))
      .map(item => new ChangelogEntryMapper().convert(toolId, changelog, item));
  };
  const cursor = convert('cursor', 'cursor-changelog.xml');
  assert.equal(cursor.length, 3);
  assert.ok(cursor.every(({ version, notes }) => version === null && notes === 'Shortened summary .'));
  assert.equal(cursor[0].publishedAt, '2026-12-07T00:00:00.000Z');
  assert.equal(convert('github-copilot', 'copilot-changelog.xml').length, 2);
});

test('invalid changelog entries and unsafe or malformed feeds are refused', () => {
  const changelog = source('cursor', 'rss_changelog');
  const [item] = parseRss(readFixture('cursor-changelog.xml'));
  for (const change of [{ publishedAt: 'soon' }, { link: 'javascript:alert(1)' }, { link: 'https://example.org/x' },
    { title: '' }, { identifier: 'x'.repeat(301) }]) {
    assert.equal(new ChangelogEntryMapper().convert('cursor', changelog, { ...item, ...change }), null);
  }
  for (const body of ['', '<html></html>', '<rss><channel></channel></rss>', '<rss><channel><item>',
    '<!DOCTYPE rss [<!ENTITY a "b">]><rss><channel><item><title>x</title></item></channel></rss>']) {
    assert.throws(() => parseRss(body), { code: 'FEED_INVALID' });
  }
});

test('service status uses only the selected components', () => {
  const mapper = new ServiceStatusMapper();
  const names = source('openai-codex', 'service_status').components;
  const change = (name, status) => ({
    ...statuses['openai-codex'],
    components: statuses['openai-codex'].components.map(component => component.name === name ? { ...component, status } : component),
  });
  for (const toolId of Object.keys(statuses)) {
    assert.equal(mapper.convert(source(toolId, 'service_status').components, statuses[toolId]).status, 'operational');
  }
  assert.deepEqual(mapper.convert(names, change('CLI', 'partial_outage')), { status: 'partial_outage', description: 'Affected: CLI' });
  assert.equal(mapper.convert(names, change('Images', 'major_outage')).status, 'operational');
  assert.throws(() => mapper.convert(names, change('CLI', 'melting')), { code: 'STATUS_UNKNOWN' });
  assert.throws(() => mapper.convert([...names, 'Renamed'], statuses['openai-codex']), { code: 'COMPONENT_MISSING' });
  assert.throws(() => mapper.convert(names, { status: {} }), { code: 'RESPONSE_INVALID' });

  const { id } = statuses['openai-codex'].components.find(({ name }) => name === 'CLI');
  const maintenance = status => ({ ...statuses['openai-codex'], scheduled_maintenances: [{ status, components: [{ id }] }] });
  assert.equal(mapper.convert(names, maintenance('scheduled')).status, 'operational');
  assert.equal(mapper.convert(names, maintenance('in_progress')).status, 'maintenance');
});

test('text that PostgreSQL cannot store is removed', () => {
  assert.equal(cleanText('a\u0000b\uD83D', 10), 'ab');
  assert.equal(cleanText('ab😀', 3), 'ab');
  assert.equal(cleanText('ab😀', 4), 'ab😀');
});

test('versions are read only from the version field of an issue template', () => {
  const read = (toolId, body) => convertIssue(toolId, { ...issues[toolId][0], body }).affectedVersionCandidates;
  const claude = answer => read('claude-code', `### Is this a regression?\n\nYes\n\n### Claude Code Version\n\n${answer}\n\n### Platform\n\n9.9.9`);
  assert.deepEqual(claude('2.1.358 (Claude Code)'), ['2.1.358']);
  assert.deepEqual(claude('Claude 20.3155.2.0, Claude Code v2.1.358.'), ['2.1.358']);
  assert.deepEqual(claude('2.1.359-ccs.sha76a4a56861d1'), ['2.1.359-ccs.sha76a4a56861d1']);
  assert.deepEqual(claude('_No response_'), []);
  assert.deepEqual(read('claude-code', 'Broken since 2.1.358'), []);
  assert.deepEqual(read('openai-codex', '### What version of Codex CLI is running?\n\n`codex-cli 0.180.0-alpha.5.1`'), ['0.180.0-alpha.5.1']);
  assert.deepEqual(read('google-antigravity', '### Antigravity CLI Version\n\n1.6.7. Also seen on 1.6.6.'), ['1.6.7', '1.6.6']);
  assert.deepEqual(read('gemini-cli', '### Client information\n\n0.74.1'), []);
});

test('bot labels never raise the evidence level, and maintainer labels do', () => {
  const evidence = (toolId, name) => {
    const { evidenceLevel, evidenceRule } = convertIssue(toolId, { ...issues[toolId][0], pull_request: undefined, labels: [{ name }] });
    return [evidenceLevel, evidenceRule];
  };
  assert.deepEqual(evidence('claude-code', 'has repro'), ['reported', 'none']);
  assert.deepEqual(evidence('cline', 'Investigation Needed'), ['acknowledged', 'label:Investigation Needed']);
});

test('fix references need a fix in the same line and the same repository', () => {
  const notes = ['- Fixed a crash (anthropics/claude-code#103253, #7)', '- Added a setting (#8)', '- Fixed in other/project#9',
    '- fix(core): text https://github.com/anthropics/claude-code/issues/10', '- Fixed https://github.com/anthropics/claude-code/pull/11',
    '- Prefix change #12'].join('\n');
  assert.deepEqual(findFixedIssueNumbers(notes, 'anthropics/claude-code'), [103253, 7, 10]);
});
