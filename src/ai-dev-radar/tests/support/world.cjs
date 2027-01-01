const { createHash } = require('node:crypto');
const { createCollectionPlan } = require('../../../../dist/ai-dev-radar/collectors/collection-plan');
const { RadarCollectorRunner } = require('../../../../dist/ai-dev-radar/collectors/radar-collector-runner');
const { SourceJob } = require('../../../../dist/ai-dev-radar/collectors/source-job');
const { RADAR_TOOLS } = require('../../../../dist/ai-dev-radar/configuration/provider-registry');
const { readRadarIntervals } = require('../../../../dist/ai-dev-radar/configuration/radar-intervals');
const { SourceStateRepository } = require('../../../../dist/ai-dev-radar/repositories/source-state.repository');
const { createClient, readFixture, readJsonFixture, recordingLogger } = require('./fake-sources.cjs');

const intervals = readRadarIntervals({}, []);
const tags = readJsonFixture('npm-tags.json');
const statuses = readJsonFixture('service-status.json');
const recordedReleases = readJsonFixture('github-releases.json');
const recordedIssues = readJsonFixture('github-issues.json');
const repositories = new Map(RADAR_TOOLS.flatMap(tool => tool.sources
  .filter(({ type }) => type === 'github_releases').map(({ repository }) => [repository, tool.id])));

const iso = time => new Date(time).toISOString().replace('.000Z', 'Z');
const release = (toolPrefix, patch, createdAt) => ({
  tag_name: `${toolPrefix}${patch}`, name: null, body: null, draft: false, prerelease: false,
  created_at: iso(createdAt), published_at: iso(createdAt), html_url: `https://github.com/example/releases/${patch}`,
});
const issue = (number, createdAt, updatedAt = createdAt, changes = {}) => ({
  number, title: `Issue ${number}`, html_url: `https://github.com/example/issues/${number}`, state: 'open', state_reason: null,
  labels: [{ name: 'bug' }], body: null, created_at: iso(createdAt), updated_at: iso(updatedAt), closed_at: null, ...changes,
});

class World {
  constructor(writer, now) {
    this.writer = writer;
    this.now = now;
    this.releases = structuredClone(recordedReleases);
    this.issues = structuredClone(recordedIssues);
    this.tags = structuredClone(tags);
    this.statuses = structuredClone(statuses);
    this.overrides = [];
    this.logger = recordingLogger();
  }

  respond = async request => {
    for (const override of this.overrides) {
      const response = await override(request);
      if (response) return response;
    }
    const { url } = request;
    const parameter = name => url.searchParams.get(name);
    if (url.pathname === '/search/issues') {
      const [, repository, from] = /^repo:(\S+) is:issue created:>=(\S+)$/.exec(parameter('q'));
      const found = this.issues[repositories.get(repository)].filter(entry => !entry.pull_request && entry.created_at >= from)
        .sort((first, second) => first.created_at.localeCompare(second.created_at));
      return { body: { total_count: found.length, incomplete_results: false, items: found.slice(0, Number(parameter('per_page'))) } };
    }
    if (url.hostname === 'api.github.com') {
      const [, , owner, name, kind] = url.pathname.split('/');
      const toolId = repositories.get(`${owner}/${name}`);
      const size = Number(parameter('per_page'));
      const offset = (Number(parameter('page')) - 1) * size;
      const entries = kind === 'releases'
        ? [...this.releases[toolId]].sort((first, second) => second.created_at.localeCompare(first.created_at))
        : this.issues[toolId].filter(entry => entry.updated_at >= parameter('since'))
          .sort((first, second) => first.updated_at.localeCompare(second.updated_at));
      const body = JSON.stringify(entries.slice(offset, offset + size));
      const etag = `"${createHash('sha1').update(body).digest('hex')}"`;
      return request.headers['If-None-Match'] === etag ? { status: 304 } : { body, headers: { etag } };
    }
    if (url.hostname === 'registry.npmjs.org') {
      const tool = RADAR_TOOLS.find(({ sources }) => sources.some(({ packageName }) => packageName
        && url.pathname === `/-/package/${packageName}/dist-tags`));
      return { body: this.tags[tool.id] };
    }
    if (url.hostname === 'cursor.com') return { body: readFixture('cursor-changelog.xml') };
    if (url.hostname === 'github.blog') return { body: readFixture('copilot-changelog.xml') };
    const tool = RADAR_TOOLS.find(({ sources }) => sources.some(source => source.type === 'service_status' && source.url === url.href));
    return { body: this.statuses[tool.id] };
  };

  async run(select = () => true, runOptions = {}) {
    const states = new SourceStateRepository(this.writer);
    const http = createClient({ respond: this.respond, store: states, logger: this.logger, now: () => this.now });
    await http.client.gate.load();
    const jobs = createCollectionPlan(RADAR_TOOLS, intervals, http.client).filter(select)
      .map(definition => new SourceJob(definition, states, this.logger, { ignoresSchedule: false, now: () => this.now }));
    const results = await new RadarCollectorRunner(this.logger, runOptions.limits).runAll(jobs, runOptions.shutdown);
    return { results, requests: http.requests, outcomes: results.map(({ outcome }) => outcome) };
  }
}

module.exports = { issue, iso, release, World };
