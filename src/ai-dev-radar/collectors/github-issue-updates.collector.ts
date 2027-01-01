import { GithubIssuesSource } from '../configuration/provider-registry';
import { RadarHttpClient } from '../http/radar-http-client';
import { parseJson } from '../mappers/external-text';
import { saveIssues } from '../repositories/issue.repository';
import { convertIssues, parseIssues } from './github-issue-page';
import { formatGithubDate, requestGithub } from './github-request';
import { SourceCollection, SourceCollector, SourceOutcome } from './source-collector';

const PAGE_SIZE = 100;
const MAXIMUM_PAGES_PER_RUN = 15;

export interface IssueUpdateWindow {
  readonly firstWindowMilliseconds: number;
  readonly overlapMilliseconds: number;
  readonly keepsCursor: boolean;
  readonly isOptional: boolean;
}

export class GithubIssueUpdatesCollector implements SourceCollector {
  constructor(
    private readonly http: RadarHttpClient,
    private readonly source: GithubIssuesSource,
    private readonly window: IssueUpdateWindow,
  ) {}

  async collect(collection: SourceCollection): Promise<SourceOutcome> {
    const { state, startedAt, signal, toolId } = collection;
    const start = state.cursorAt ?? new Date(startedAt.getTime() - this.window.firstWindowMilliseconds);
    let since = formatGithubDate(new Date(start.getTime() - this.window.overlapMilliseconds));
    let cursorAt = start;
    let page = 1;

    for (let requestCount = 1; requestCount <= MAXIMUM_PAGES_PER_RUN; requestCount++) {
      const isFirstRequest = requestCount === 1;
      const response = await requestGithub(this.http, {
        path: `/repos/${this.source.repository}/issues`,
        parameters: {
          state: 'all', sort: 'updated', direction: 'asc', since, per_page: String(PAGE_SIZE), page: String(page),
        },
        signal,
        etag: isFirstRequest ? state.etag : null,
        isOptional: this.window.isOptional,
      });
      if (response.status === 'not_modified') return 'succeeded';

      const issues = parseIssues(parseJson(response.body));
      const lastUpdate = issues.at(-1)?.updated_at ?? since;
      cursorAt = new Date(Math.max(cursorAt.getTime(), Date.parse(lastUpdate)));
      const isLastPage = issues.length < PAGE_SIZE;
      const isSameRequestNextTime = isFirstRequest && isLastPage && cursorAt.getTime() === state.cursorAt?.getTime();
      await collection.saveProgress(
        {
          cursorAt: isLastPage && !this.window.keepsCursor ? null : cursorAt,
          nextPage: null,
          etag: isSameRequestNextTime && this.window.keepsCursor ? response.etag : null,
        },
        (manager) => saveIssues(manager, convertIssues(toolId, this.source, issues)),
      );
      if (isLastPage) return 'succeeded';

      page = lastUpdate === since ? page + 1 : 1;
      since = lastUpdate;
    }
    return 'partial';
  }
}
