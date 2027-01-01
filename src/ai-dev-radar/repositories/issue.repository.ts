import { EntityManager } from 'typeorm';

export type IssueKind = 'bug' | 'regression' | 'other';
export type EvidenceLevel = 'reported' | 'reproduced' | 'acknowledged' | 'fixed';

export interface IssueRecord {
  readonly toolId: string;
  readonly issueNumber: number;
  readonly title: string;
  readonly sourceUrl: string;
  readonly state: string;
  readonly stateReason: string | null;
  readonly labels: readonly string[];
  readonly kind: IssueKind;
  readonly classificationRule: string;
  readonly evidenceLevel: EvidenceLevel;
  readonly evidenceRule: string;
  readonly affectedVersionCandidates: readonly string[];
  readonly lastWorkingVersionCandidates: readonly string[];
  readonly isDuplicate: boolean;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly closedAt: string | null;
}

export async function saveIssues(manager: EntityManager, issues: readonly IssueRecord[]): Promise<void> {
  const uniqueIssues = [...new Map(issues.map((issue) => [issue.issueNumber, issue])).values()];
  const storedIssues = uniqueIssues.filter(({ kind }) => kind !== 'other');
  const unrelatedIssues = uniqueIssues.filter(({ kind }) => kind === 'other');
  if (storedIssues.length > 0) await upsertIssues(manager, storedIssues);
  if (unrelatedIssues.length > 0) await removeReclassifiedIssues(manager, unrelatedIssues);
}

const FIRST_KNOWN_VERSION = (candidates: string): string => `(
  SELECT candidate.version
  FROM jsonb_array_elements_text(${candidates}) WITH ORDINALITY AS candidate(version, position)
  WHERE EXISTS (
    SELECT 1 FROM ai_dev_radar.releases known
    WHERE known.tool_id = incoming."toolId" AND known.version = candidate.version)
  ORDER BY candidate.position LIMIT 1)`;

const IS_STILL_FIXED = "stored.fixed_in_version IS NOT NULL AND EXCLUDED.state_reason = 'completed'";

async function upsertIssues(manager: EntityManager, issues: readonly IssueRecord[]): Promise<void> {
  await manager.query(
    `INSERT INTO ai_dev_radar.issues AS stored
       (tool_id, issue_number, title, source_url, state, state_reason, labels, kind, evidence_level,
        evidence_rule, classification_rule, affected_version, last_working_version, is_duplicate,
        created_at, updated_at, closed_at)
     SELECT "toolId", "issueNumber", title, "sourceUrl", state, "stateReason", labels, kind, "evidenceLevel",
            "evidenceRule", "classificationRule", ${FIRST_KNOWN_VERSION('"affectedVersionCandidates"')},
            ${FIRST_KNOWN_VERSION('"lastWorkingVersionCandidates"')}, "isDuplicate",
            "createdAt", "updatedAt", "closedAt"
     FROM jsonb_to_recordset($1::jsonb) AS incoming(
       "toolId" text, "issueNumber" integer, title text, "sourceUrl" text, state text, "stateReason" text,
       labels text[], kind text, "classificationRule" text, "isDuplicate" boolean, "evidenceLevel" text,
       "evidenceRule" text, "affectedVersionCandidates" jsonb, "lastWorkingVersionCandidates" jsonb,
       "createdAt" timestamptz, "updatedAt" timestamptz, "closedAt" timestamptz)
     ON CONFLICT (tool_id, issue_number) DO UPDATE
       SET title = EXCLUDED.title, source_url = EXCLUDED.source_url, state = EXCLUDED.state,
           state_reason = EXCLUDED.state_reason, labels = EXCLUDED.labels, kind = EXCLUDED.kind,
           classification_rule = EXCLUDED.classification_rule, is_duplicate = EXCLUDED.is_duplicate,
           updated_at = EXCLUDED.updated_at, closed_at = EXCLUDED.closed_at,
           affected_version = COALESCE(EXCLUDED.affected_version, stored.affected_version),
           last_working_version = COALESCE(EXCLUDED.last_working_version, stored.last_working_version),
           evidence_level = CASE WHEN ${IS_STILL_FIXED} THEN stored.evidence_level ELSE EXCLUDED.evidence_level END,
           evidence_rule = CASE WHEN ${IS_STILL_FIXED} THEN stored.evidence_rule ELSE EXCLUDED.evidence_rule END,
           fixed_in_version = CASE WHEN ${IS_STILL_FIXED} THEN stored.fixed_in_version END
       WHERE stored.updated_at <= EXCLUDED.updated_at`,
    [JSON.stringify(issues)],
  );
}

async function removeReclassifiedIssues(manager: EntityManager, issues: readonly IssueRecord[]): Promise<void> {
  await manager.query(
    `DELETE FROM ai_dev_radar.issues stored
     USING jsonb_to_recordset($1::jsonb) AS incoming("toolId" text, "issueNumber" integer, "updatedAt" timestamptz)
     WHERE stored.tool_id = incoming."toolId" AND stored.issue_number = incoming."issueNumber"
       AND stored.updated_at <= incoming."updatedAt"`,
    [JSON.stringify(issues.map(({ toolId, issueNumber, updatedAt }) => ({ toolId, issueNumber, updatedAt })))],
  );
}
