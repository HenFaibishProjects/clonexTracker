import { RssChangelogSource } from '../configuration/provider-registry';
import { RssItem } from '../parsers/rss-parser';
import { ReleaseRecord } from '../repositories/release.repository';
import { cleanText, isLinkTo, readDate } from './external-text';

const MAXIMUM_TITLE_LENGTH = 500;
const MAXIMUM_IDENTIFIER_LENGTH = 300;
const MAXIMUM_NOTES_LENGTH = 2_000;
const HTML_TAG = /<[^>]*>/g;

export class ChangelogEntryMapper {
  convert(toolId: string, source: RssChangelogSource, item: RssItem): ReleaseRecord | null {
    const title = cleanText(item.title, MAXIMUM_TITLE_LENGTH);
    const externalId = cleanText(item.identifier, item.identifier.length);
    const publishedAt = readDate(item.publishedAt);
    if (title === '' || publishedAt === null || !isLinkTo(item.link, source.allowedHosts)) return null;
    if (externalId === '' || externalId.length > MAXIMUM_IDENTIFIER_LENGTH) return null;

    const description = item.description.replace(HTML_TAG, ' ').replace(/\s+/g, ' ');
    return {
      toolId,
      externalId,
      version: null,
      title,
      isPrerelease: false,
      publishedAt,
      notes: cleanText(description, MAXIMUM_NOTES_LENGTH) || null,
      sourceUrl: item.link,
    };
  }
}
