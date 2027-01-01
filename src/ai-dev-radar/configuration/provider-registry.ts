export interface GithubReleasesSource {
  readonly type: 'github_releases';
  readonly repository: string;
  readonly stableTagPattern: RegExp;
  readonly prereleaseTagPattern: RegExp | null;
}

export interface GithubIssuesSource {
  readonly type: 'github_issues';
  readonly repository: string;
}

export interface NpmTagsSource {
  readonly type: 'npm_tags';
  readonly packageName: string;
  readonly channels: readonly string[];
}

export interface RssChangelogSource {
  readonly type: 'rss_changelog';
  readonly url: string;
  readonly category: string | null;
}

export interface ServiceStatusSource {
  readonly type: 'service_status';
  readonly url: string;
  readonly components: readonly string[];
}

export type RadarSource =
  | GithubReleasesSource
  | GithubIssuesSource
  | NpmTagsSource
  | RssChangelogSource
  | ServiceStatusSource;

export interface RadarTool {
  readonly id: string;
  readonly name: string;
  readonly isEnabled: boolean;
  readonly notice: string | null;
  readonly sources: readonly RadarSource[];
}

export interface RadarCoverage {
  readonly releases: 'versioned' | 'changelog_only' | 'unavailable';
  readonly prereleases: 'versioned' | 'unavailable';
  readonly issues: 'public_tracker' | 'unavailable';
  readonly serviceStatus: 'official' | 'unavailable';
}

export interface ParsedReleaseTag {
  readonly version: string;
  readonly isPrerelease: boolean;
}

export const RADAR_TOOLS: readonly RadarTool[] = [
  {
    id: 'claude-code',
    name: 'Claude Code',
    isEnabled: true,
    notice: null,
    sources: [
      {
        type: 'github_releases',
        repository: 'anthropics/claude-code',
        stableTagPattern: /^v(\d+\.\d+\.\d+)$/,
        prereleaseTagPattern: null,
      },
      { type: 'github_issues', repository: 'anthropics/claude-code' },
      { type: 'npm_tags', packageName: '@anthropic-ai/claude-code', channels: ['stable', 'latest', 'next'] },
      { type: 'service_status', url: 'https://status.claude.com/api/v2/summary.json', components: ['Claude Code'] },
    ],
  },
  {
    id: 'openai-codex',
    name: 'OpenAI Codex',
    isEnabled: true,
    notice: 'Releases cover the Codex CLI.',
    sources: [
      {
        type: 'github_releases',
        repository: 'openai/codex',
        stableTagPattern: /^rust-v(\d+\.\d+\.\d+)$/,
        prereleaseTagPattern: /^rust-v(\d+\.\d+\.\d+-alpha\.\d+(?:\.\d+)*)$/,
      },
      { type: 'github_issues', repository: 'openai/codex' },
      { type: 'npm_tags', packageName: '@openai/codex', channels: ['latest', 'alpha'] },
      {
        type: 'service_status',
        url: 'https://status.openai.com/api/v2/summary.json',
        components: ['CLI', 'VS Code extension', 'Codex API'],
      },
    ],
  },
  {
    id: 'github-copilot',
    name: 'GitHub Copilot',
    isEnabled: true,
    notice: 'Versions and issues cover the Copilot CLI, not the editor integrations.',
    sources: [
      {
        type: 'github_releases',
        repository: 'github/copilot-cli',
        stableTagPattern: /^v(\d+\.\d+\.\d+)$/,
        prereleaseTagPattern: /^v(\d+\.\d+\.\d+-\d+)$/,
      },
      { type: 'github_issues', repository: 'github/copilot-cli' },
      { type: 'npm_tags', packageName: '@github/copilot', channels: ['latest', 'prerelease'] },
      { type: 'rss_changelog', url: 'https://github.blog/changelog/label/copilot/feed/', category: 'Copilot' },
      {
        type: 'service_status',
        url: 'https://www.githubstatus.com/api/v2/summary.json',
        components: ['Copilot', 'Copilot AI Model Providers'],
      },
    ],
  },
  {
    id: 'cursor',
    name: 'Cursor',
    isEnabled: true,
    notice: 'Issue reports are not available from a permitted public source. This does not indicate stability.',
    sources: [
      { type: 'rss_changelog', url: 'https://cursor.com/changelog/rss.xml', category: null },
      {
        type: 'service_status',
        url: 'https://status.x.ai/api/compat/summary.json',
        components: ['IDE', 'Third-party Model Providers'],
      },
    ],
  },
  {
    id: 'google-antigravity',
    name: 'Google Antigravity',
    isEnabled: true,
    notice: 'Versions and issues cover the Antigravity CLI, not the desktop app.',
    sources: [
      {
        type: 'github_releases',
        repository: 'google-antigravity/antigravity-cli',
        stableTagPattern: /^(\d+\.\d+\.\d+)$/,
        prereleaseTagPattern: null,
      },
      { type: 'github_issues', repository: 'google-antigravity/antigravity-cli' },
    ],
  },
  {
    id: 'gemini-cli',
    name: 'Gemini CLI',
    isEnabled: true,
    notice: 'Available to Gemini Code Assist Standard or Enterprise and paid API key users. Google moved other users to Antigravity CLI.',
    sources: [
      {
        type: 'github_releases',
        repository: 'google-gemini/gemini-cli',
        stableTagPattern: /^v(\d+\.\d+\.\d+)$/,
        prereleaseTagPattern: /^v(\d+\.\d+\.\d+-(?:preview|nightly)\.[0-9A-Za-z.]+)$/,
      },
      { type: 'github_issues', repository: 'google-gemini/gemini-cli' },
      { type: 'npm_tags', packageName: '@google/gemini-cli', channels: ['latest', 'preview', 'nightly'] },
    ],
  },
  {
    id: 'cline',
    name: 'Cline',
    isEnabled: true,
    notice: 'Versions cover the VS Code extension.',
    sources: [
      {
        type: 'github_releases',
        repository: 'cline/cline',
        stableTagPattern: /^v(\d+\.\d+\.\d+)$/,
        prereleaseTagPattern: null,
      },
      { type: 'github_issues', repository: 'cline/cline' },
    ],
  },
];

export function findEnabledTools(tools: readonly RadarTool[] = RADAR_TOOLS): RadarTool[] {
  return tools.filter((tool) => tool.isEnabled);
}

export function describeCoverage(tool: RadarTool): RadarCoverage {
  const releases = tool.sources.find((source) => source.type === 'github_releases');
  const hasSource = (type: RadarSource['type']): boolean => tool.sources.some((source) => source.type === type);
  const changelogCoverage = hasSource('rss_changelog') ? 'changelog_only' : 'unavailable';

  return {
    releases: releases ? 'versioned' : changelogCoverage,
    prereleases: releases?.prereleaseTagPattern ? 'versioned' : 'unavailable',
    issues: hasSource('github_issues') ? 'public_tracker' : 'unavailable',
    serviceStatus: hasSource('service_status') ? 'official' : 'unavailable',
  };
}

export function parseReleaseTag(source: GithubReleasesSource, tag: string): ParsedReleaseTag | null {
  const stableVersion = source.stableTagPattern.exec(tag)?.[1];
  if (stableVersion) return { version: stableVersion, isPrerelease: false };

  const prereleaseVersion = source.prereleaseTagPattern?.exec(tag)?.[1];
  return prereleaseVersion ? { version: prereleaseVersion, isPrerelease: true } : null;
}
