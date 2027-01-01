import { RssChangelogSource } from '../configuration/provider-registry';
import { RadarHttpClient } from '../http/radar-http-client';
import { ChangelogEntryMapper } from '../mappers/changelog-entry.mapper';
import { parseRss, RssItem } from '../parsers/rss-parser';
import { RadarCollectionError } from '../radar-error';
import { ReleaseRecord, saveReleases } from '../repositories/release.repository';
import { SourceCollection, SourceCollector, SourceOutcome } from './source-collector';

export class ChangelogCollector implements SourceCollector {
  private readonly mapper = new ChangelogEntryMapper();

  constructor(
    private readonly http: RadarHttpClient,
    private readonly source: RssChangelogSource,
  ) {}

  async collect(collection: SourceCollection): Promise<SourceOutcome> {
    const { state, signal, toolId } = collection;
    const response = await this.http.get({
      url: this.source.url,
      allowedHosts: this.source.allowedHosts,
      accept: 'application/rss+xml, application/xml;q=0.9, text/xml;q=0.8',
      signal,
      etag: state.etag,
    });
    if (response.status === 'not_modified') return 'succeeded';

    const items = parseRss(response.body).filter((item) => this.isSelected(item));
    const entries = items
      .map((item) => this.mapper.convert(toolId, this.source, item))
      .filter((entry): entry is ReleaseRecord => entry !== null);
    const invalidCount = items.length - entries.length;
    if (items.length > 0 && entries.length === 0) throw new RadarCollectionError('NO_VALID_ENTRIES');
    if (invalidCount > 0) {
      collection.logger.warn(`AI Dev Radar skipped ${invalidCount} invalid changelog entries for ${toolId}.`);
    }
    await collection.saveProgress(
      { cursorAt: null, nextPage: null, etag: response.etag },
      (manager) => saveReleases(manager, entries),
    );
    return 'succeeded';
  }

  private isSelected(item: RssItem): boolean {
    return this.source.category === null || item.categories.includes(this.source.category);
  }
}
