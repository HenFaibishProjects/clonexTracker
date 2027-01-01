import { z } from 'zod';
import { INITIAL_ISSUES_MILLISECONDS } from '../configuration/collection-windows';
import { GithubIssuesSource } from '../configuration/provider-registry';
import { RadarHttpClient } from '../http/radar-http-client';
import { parseJson } from '../mappers/external-text';
import { RadarCollectionError } from '../radar-error';
import { saveIssues } from '../repositories/issue.repository';
import { convertIssues, parseIssues } from './github-issue-page';
import { formatGithubDate, requestGithub } from './github-request';
import { SourceCollection, SourceCollector, SourceOutcome } from './source-collector';

const PAGE_SIZE = 100;
const MAXIMUM_PAGES_PER_RUN = 20;

const searchResponseSchema = z.object({
  total_count: z.number().int().nonnegative(),
  incomplete_results: z.boolean(),
  items: z.array(z.unknown()),
});

export class GithubIssueHistoryCollector implements SourceCollector {
  constructor(
    private readonly http: RadarHttpClient,
    private readonly source: GithubIssuesSource,
  ) {}

  async collect(collection: SourceCollection): Promise<SourceOutcome> {
    const { state, startedAt, signal, toolId } = collection;
    let createdFrom = formatGithubDate(state.cursorAt ?? new Date(startedAt.getTime() - INITIAL_ISSUES_MILLISECONDS));

    for (let requestCount = 1; requestCount <= MAXIMUM_PAGES_PER_RUN; requestCount++) {
      const response = await requestGithub(this.http, {
        path: '/search/issues',
        parameters: {
          q: `repo:${this.source.repository} is:issue created:>=${createdFrom}`,
          sort: 'created', order: 'asc', per_page: String(PAGE_SIZE),
        },
        signal,
        etag: null,
        isOptional: true,
      });
      if (response.status === 'not_modified') throw new RadarCollectionError('RESPONSE_INVALID');

      const result = searchResponseSchema.safeParse(parseJson(response.body));
      if (!result.success) throw new RadarCollectionError('RESPONSE_INVALID');
      if (result.data.incomplete_results) throw new RadarCollectionError('SEARCH_INCOMPLETE');

      const issues = parseIssues(result.data.items);
      const isLastPage = result.data.total_count <= issues.length;
      const lastCreation = issues.at(-1)?.created_at ?? createdFrom;
      if (!isLastPage && lastCreation === createdFrom) throw new RadarCollectionError('SEARCH_STALLED');

      await collection.saveProgress(
        { cursorAt: new Date(lastCreation), nextPage: null, etag: null },
        (manager) => saveIssues(manager, convertIssues(toolId, this.source, issues)),
      );
      if (isLastPage) return 'succeeded';
      createdFrom = lastCreation;
    }
    return 'partial';
  }
}
