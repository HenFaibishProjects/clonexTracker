import { INITIAL_RELEASES_MILLISECONDS } from '../configuration/collection-windows';
import { GithubReleasesSource } from '../configuration/provider-registry';
import { RadarHttpClient } from '../http/radar-http-client';
import { parseJson } from '../mappers/external-text';
import { GithubRelease, GithubReleaseMapper } from '../mappers/github-release.mapper';
import { RadarCollectionError } from '../radar-error';
import { ReleaseRecord, saveReleases } from '../repositories/release.repository';
import { requestGithub } from './github-request';
import { SourceCollection, SourceCollector, SourceOutcome } from './source-collector';

const MAXIMUM_PAGES_PER_RUN = 15;

export interface ReleaseWindow {
  readonly milliseconds: number;
  readonly startsAtCursor: boolean;
  readonly isOptional: boolean;
}

export class GithubReleasesCollector implements SourceCollector {
  private readonly mapper = new GithubReleaseMapper();

  constructor(
    private readonly http: RadarHttpClient,
    private readonly source: GithubReleasesSource,
    private readonly window: ReleaseWindow,
  ) {}

  async collect(collection: SourceCollection): Promise<SourceOutcome> {
    const { state, startedAt, signal } = collection;
    const windowEnd = this.window.startsAtCursor && state.cursorAt ? state.cursorAt : startedAt;
    const oldestCreation = windowEnd.getTime() - this.window.milliseconds;
    const firstPage = state.nextPage ?? 1;
    let firstPageEtag: string | null = null;
    let recognizedCount = 0;
    let unrecognizedCount = 0;

    for (let page = firstPage; page < firstPage + MAXIMUM_PAGES_PER_RUN; page++) {
      const response = await requestGithub(this.http, {
        path: `/repos/${this.source.repository}/releases`,
        parameters: { per_page: String(this.source.pageSize), page: String(page) },
        signal,
        etag: page === 1 && this.window.startsAtCursor ? state.etag : null,
        isOptional: this.window.isOptional,
      });
      if (response.status === 'not_modified') {
        await collection.saveProgress({ nextPage: null, cursorAt: startedAt, etag: state.etag });
        return 'succeeded';
      }
      if (page === 1) firstPageEtag = response.etag;

      const releases = this.parsePage(response.body);
      const relatedReleases = releases.filter((release) => !this.isUnrelated(release));
      const records = this.convertAll(collection.toolId, relatedReleases);
      recognizedCount += records.length;
      unrecognizedCount += relatedReleases.length - records.length;

      const oldest = releases.at(-1);
      const isLastPage = releases.length < this.source.pageSize
        || (oldest !== undefined && Date.parse(oldest.created_at) < oldestCreation);
      const oldestPublication = startedAt.getTime() - INITIAL_RELEASES_MILLISECONDS;
      const recentRecords = records.filter(({ publishedAt }) => Date.parse(publishedAt) >= oldestPublication);
      if (isLastPage) this.reportUnrecognized(collection, recognizedCount, unrecognizedCount);
      await collection.saveProgress(
        isLastPage
          ? { nextPage: null, cursorAt: startedAt, etag: firstPageEtag }
          : { nextPage: page + 1, cursorAt: state.cursorAt, etag: null },
        (manager) => saveReleases(manager, recentRecords),
      );
      if (isLastPage) return 'succeeded';
    }
    return 'partial';
  }

  private parsePage(body: string): GithubRelease[] {
    const values = parseJson(body);
    if (!Array.isArray(values)) throw new RadarCollectionError('RESPONSE_INVALID');
    return values.map((value) => {
      const release = this.mapper.parse(value);
      if (release === null) throw new RadarCollectionError('RESPONSE_INVALID');
      return release;
    });
  }

  private isUnrelated(release: GithubRelease): boolean {
    return release.draft || (this.source.unrelatedTagPattern?.test(release.tag_name) ?? false);
  }

  private convertAll(toolId: string, releases: readonly GithubRelease[]): ReleaseRecord[] {
    return releases
      .map((release) => this.mapper.convert(toolId, this.source, release))
      .filter((record): record is ReleaseRecord => record !== null);
  }

  private reportUnrecognized(collection: SourceCollection, recognizedCount: number, unrecognizedCount: number): void {
    if (unrecognizedCount === 0) return;
    if (recognizedCount === 0) throw new RadarCollectionError('NO_RECOGNIZED_RELEASES');
    collection.logger.warn(`AI Dev Radar skipped ${unrecognizedCount} unrecognized releases for ${collection.toolId}.`);
  }
}
