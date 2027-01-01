import { GithubIssuesSource } from '../configuration/provider-registry';
import { GithubIssue, GithubIssueMapper } from '../mappers/github-issue.mapper';
import { RadarCollectionError } from '../radar-error';
import { IssueRecord } from '../repositories/issue.repository';

const mapper = new GithubIssueMapper();

export function parseIssues(values: unknown): GithubIssue[] {
  if (!Array.isArray(values)) throw new RadarCollectionError('RESPONSE_INVALID');
  return values.map((value) => {
    const issue = mapper.parse(value);
    if (issue === null) throw new RadarCollectionError('RESPONSE_INVALID');
    return issue;
  });
}

export function convertIssues(toolId: string, source: GithubIssuesSource, issues: readonly GithubIssue[]): IssueRecord[] {
  return issues
    .map((issue) => mapper.convert(toolId, source.rules, issue))
    .filter((record): record is IssueRecord => record !== null);
}
