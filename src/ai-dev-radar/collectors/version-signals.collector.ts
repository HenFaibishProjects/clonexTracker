import {
  EVALUATED_RELEASES_MILLISECONDS, INITIAL_ISSUES_MILLISECONDS, INITIAL_RELEASES_MILLISECONDS, REPORT_WINDOW_MILLISECONDS,
} from '../configuration/collection-windows';
import { GithubIssueRules } from '../configuration/provider-registry';
import { findFixedIssueNumbers } from '../parsers/fix-reference-parser';
import {
  countReportsByVersion, findIssueLoadCompletion, findReleaseNotes, saveFixReferences, saveVersionSignals,
  VersionReportCounts,
} from '../repositories/signal.repository';
import { compareStableVersions } from '../signals/stable-version';
import { evaluateVersions, VersionReports } from '../signals/version-signal';
import { SourceCollection, SourceCollector, SourceOutcome } from './source-collector';

export class VersionSignalsCollector implements SourceCollector {
  constructor(
    private readonly repository: string,
    private readonly rules: GithubIssueRules | null,
  ) {}

  async collect(collection: SourceCollection): Promise<SourceOutcome> {
    const { startedAt, toolId } = collection;
    const now = startedAt.getTime();
    await collection.saveProgress({ cursorAt: null, nextPage: null, etag: null }, async (manager) => {
      const releaseNotes = await findReleaseNotes(manager, toolId, new Date(now - INITIAL_RELEASES_MILLISECONDS));
      const references = releaseNotes.flatMap(({ version, publishedAt, notes }) =>
        findFixedIssueNumbers(notes, this.repository)
          .map((issueNumber) => ({ issueNumber, version, publishedAt: publishedAt.toISOString() })));
      await saveFixReferences(manager, toolId, references);

      const counts = await countReportsByVersion(
        manager, toolId, new Date(now - INITIAL_RELEASES_MILLISECONDS), REPORT_WINDOW_MILLISECONDS,
      );
      const loadCompletedAt = await findIssueLoadCompletion(manager, toolId);
      const issuesKnownSince = loadCompletedAt ? loadCompletedAt.getTime() - INITIAL_ISSUES_MILLISECONDS : Infinity;
      const reports = counts
        .map((count) => this.hideUnknownCounts(count, issuesKnownSince))
        .sort((first, second) => compareStableVersions(second.version, first.version));
      const signals = evaluateVersions(reports, startedAt).filter(({ publishedAt }, index) =>
        index === 0 || publishedAt.getTime() >= now - EVALUATED_RELEASES_MILLISECONDS);
      await saveVersionSignals(manager, toolId, startedAt.toISOString().slice(0, 10), signals);
    });
    return 'succeeded';
  }

  private hideUnknownCounts(count: VersionReportCounts, issuesKnownSince: number): VersionReports {
    const areVersionsKnown = this.rules !== null && this.rules.affectedVersionHeading !== null
      && count.publishedAt.getTime() >= issuesKnownSince;
    const areRegressionsKnown = areVersionsKnown && this.rules !== null && this.rules.regressionLabels.length > 0;
    return {
      ...count,
      bugReports: areVersionsKnown ? count.bugReports : null,
      regressionReports: areRegressionsKnown ? count.regressionReports : null,
    };
  }
}
