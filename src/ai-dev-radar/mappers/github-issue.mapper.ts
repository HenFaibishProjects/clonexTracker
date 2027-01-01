import { z } from 'zod';
import { GithubIssueRules } from '../configuration/provider-registry';
import { EvidenceLevel, IssueKind, IssueRecord } from '../repositories/issue.repository';
import { cleanText, isLinkTo, readDate } from './external-text';

const MAXIMUM_TITLE_LENGTH = 500;
const MAXIMUM_LABEL_LENGTH = 100;
const MAXIMUM_RULE_LENGTH = 80;
const MAXIMUM_VERSION_LENGTH = 80;
const MAXIMUM_VERSION_CANDIDATES = 5;
const VERSION_IN_TEXT = /(?:^|[^\d.\w]|\bv)(\d+\.\d+\.\d+(?:-[0-9A-Za-z]+(?:\.[0-9A-Za-z]+)*)?)(?!\.?\d)/g;

const githubIssueSchema = z.object({
  number: z.number().int().positive(),
  title: z.string(),
  html_url: z.string(),
  state: z.enum(['open', 'closed']),
  state_reason: z.string().max(30).nullish(),
  labels: z.array(z.union([z.string(), z.object({ name: z.string().nullish() })])),
  type: z.object({ name: z.string() }).nullish(),
  body: z.string().nullish(),
  created_at: z.string(),
  updated_at: z.string(),
  closed_at: z.string().nullish(),
  pull_request: z.unknown().optional(),
});

interface Classification {
  readonly kind: IssueKind;
  readonly rule: string;
}

interface Evidence {
  readonly level: EvidenceLevel;
  readonly rule: string;
}

export type GithubIssue = z.infer<typeof githubIssueSchema>;

export class GithubIssueMapper {
  parse(value: unknown): GithubIssue | null {
    const result = githubIssueSchema.safeParse(value);
    if (!result.success) return null;
    const { created_at: createdAt, updated_at: updatedAt } = result.data;
    return readDate(createdAt) !== null && readDate(updatedAt) !== null ? result.data : null;
  }

  convert(toolId: string, rules: GithubIssueRules, issue: GithubIssue): IssueRecord | null {
    const createdAt = readDate(issue.created_at);
    const updatedAt = readDate(issue.updated_at);
    if (issue.pull_request || createdAt === null || updatedAt === null) return null;
    if (!isLinkTo(issue.html_url, ['github.com'])) return null;

    const labels = issue.labels
      .map((label) => cleanText((typeof label === 'string' ? label : label.name) ?? '', MAXIMUM_LABEL_LENGTH))
      .filter((label) => label !== '');
    const classification = this.classify(rules, labels, issue);
    const evidence = this.findEvidence(rules, labels);
    return {
      toolId,
      issueNumber: issue.number,
      title: cleanText(issue.title, MAXIMUM_TITLE_LENGTH) || `Issue ${issue.number}`,
      sourceUrl: issue.html_url,
      state: issue.state,
      stateReason: issue.state_reason ?? null,
      labels,
      kind: classification.kind,
      classificationRule: classification.rule.slice(0, MAXIMUM_RULE_LENGTH),
      evidenceLevel: evidence.level,
      evidenceRule: evidence.rule.slice(0, MAXIMUM_RULE_LENGTH),
      affectedVersionCandidates: this.readVersions(issue.body ?? '', rules.affectedVersionHeading),
      lastWorkingVersionCandidates: this.readVersions(issue.body ?? '', rules.lastWorkingVersionHeading),
      isDuplicate: issue.state_reason === 'duplicate' || labels.some((label) => rules.duplicateLabels.includes(label)),
      createdAt,
      updatedAt,
      closedAt: issue.closed_at ? readDate(issue.closed_at) : null,
    };
  }

  private findEvidence(rules: GithubIssueRules, labels: readonly string[]): Evidence {
    const acknowledgedLabel = labels.find((label) => rules.acknowledgedLabels.includes(label));
    return acknowledgedLabel
      ? { level: 'acknowledged', rule: `label:${acknowledgedLabel}` }
      : { level: 'reported', rule: 'none' };
  }

  private readVersions(body: string, heading: string | null): string[] {
    if (heading === null) return [];
    const lines = body.split('\n').map((line) => line.trim());
    const headingIndex = lines.indexOf(`### ${heading}`);
    if (headingIndex === -1) return [];

    const followingLines = lines.slice(headingIndex + 1);
    const nextHeadingIndex = followingLines.findIndex((line) => line.startsWith('#'));
    const answer = (nextHeadingIndex === -1 ? followingLines : followingLines.slice(0, nextHeadingIndex))
      .find((line) => line !== '') ?? '';
    return [...answer.matchAll(VERSION_IN_TEXT)]
      .map((match) => match[1])
      .filter((version) => version.length <= MAXIMUM_VERSION_LENGTH)
      .slice(0, MAXIMUM_VERSION_CANDIDATES);
  }

  private classify(rules: GithubIssueRules, labels: readonly string[], issue: GithubIssue): Classification {
    const regressionLabel = labels.find((label) => rules.regressionLabels.includes(label));
    if (regressionLabel) return { kind: 'regression', rule: `label:${regressionLabel}` };

    const bugLabel = labels.find((label) => rules.bugLabels.includes(label));
    if (bugLabel) return { kind: 'bug', rule: `label:${bugLabel}` };
    if (issue.type && rules.bugTypes.includes(issue.type.name)) return { kind: 'bug', rule: `type:${issue.type.name}` };

    const headings = (issue.body ?? '').split('\n').map((line) => line.trim());
    if (rules.bugTemplateHeading !== null && headings.includes(`### ${rules.bugTemplateHeading}`)) {
      return { kind: 'bug', rule: `template:${rules.bugTemplateHeading}` };
    }
    return { kind: 'other', rule: 'none' };
  }
}
