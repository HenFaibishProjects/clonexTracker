import { z } from 'zod';
import { GithubReleasesSource, parseReleaseTag } from '../configuration/provider-registry';
import { ReleaseRecord } from '../repositories/release.repository';
import { cleanText, isLinkTo, readDate } from './external-text';

const MAXIMUM_TITLE_LENGTH = 500;
const MAXIMUM_VERSION_LENGTH = 80;
const MAXIMUM_NOTES_LENGTH = 65_536;

const githubReleaseSchema = z.object({
  tag_name: z.string().min(1).max(200),
  name: z.string().nullish(),
  body: z.string().nullish(),
  draft: z.boolean(),
  prerelease: z.boolean(),
  created_at: z.string(),
  published_at: z.string().nullable(),
  html_url: z.string(),
});

export type GithubRelease = z.infer<typeof githubReleaseSchema>;

export class GithubReleaseMapper {
  parse(value: unknown): GithubRelease | null {
    const result = githubReleaseSchema.safeParse(value);
    return result.success && readDate(result.data.created_at) !== null ? result.data : null;
  }

  convert(toolId: string, source: GithubReleasesSource, release: GithubRelease): ReleaseRecord | null {
    const tag = parseReleaseTag(source, release.tag_name);
    const publishedAt = release.published_at === null ? null : readDate(release.published_at);
    if (tag === null || publishedAt === null || release.draft) return null;
    if (tag.version.length > MAXIMUM_VERSION_LENGTH || !isLinkTo(release.html_url, ['github.com'])) return null;

    return {
      toolId,
      externalId: `github:${release.tag_name}`,
      version: tag.version,
      title: cleanText(release.name ?? '', MAXIMUM_TITLE_LENGTH) || release.tag_name,
      isPrerelease: tag.isPrerelease || release.prerelease,
      publishedAt,
      notes: cleanText(release.body ?? '', MAXIMUM_NOTES_LENGTH) || null,
      sourceUrl: release.html_url,
    };
  }
}
