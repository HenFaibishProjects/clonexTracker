import { z } from 'zod';
import { GithubIssueRules } from '../configuration/provider-registry';
import { IssueKind, IssueRecord } from '../repositories/issue.repository';
import { cleanText, isLinkTo, readDate } from './external-text';

const MAXIMUM_TITLE_LENGTH = 500;
const MAXIMUM_LABEL_LENGTH = 100;
const MAXIMUM_RULE_LENGTH = 80;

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
      isDuplicate: issue.state_reason === 'duplicate' || labels.some((label) => rules.duplicateLabels.includes(label)),
      createdAt,
      updatedAt,
      closedAt: issue.closed_at ? readDate(issue.closed_at) : null,
    };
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
