import { EntityManager } from 'typeorm';
import { VersionSignal } from '../signals/version-signal';

export interface ReleaseNotes {
  readonly version: string;
  readonly publishedAt: Date;
  readonly notes: string;
}

export interface VersionReportCounts {
  readonly version: string;
  readonly publishedAt: Date;
  readonly bugReports: number;
  readonly regressionReports: number;
}

export interface FixReference {
  readonly issueNumber: number;
  readonly version: string;
  readonly publishedAt: string;
}

export function findReleaseNotes(manager: EntityManager, toolId: string, since: Date): Promise<ReleaseNotes[]> {
  return manager.query(
    `SELECT version, published_at AS "publishedAt", notes FROM ai_dev_radar.releases
     WHERE tool_id = $1 AND published_at >= $2 AND version IS NOT NULL AND notes ~* '\\mfix'
     ORDER BY published_at`,
    [toolId, since],
  );
}

export async function saveFixReferences(
  manager: EntityManager,
  toolId: string,
  references: readonly FixReference[],
): Promise<void> {
  if (references.length === 0) return;
  await manager.query(
    `UPDATE ai_dev_radar.issues issue
     SET evidence_level = 'fixed', evidence_rule = 'release_notes', fixed_in_version = fix.version
     FROM (
       SELECT DISTINCT ON (issue.id) issue.id, reference.version
       FROM jsonb_to_recordset($2::jsonb) AS reference("issueNumber" integer, version text, "publishedAt" timestamptz)
       JOIN ai_dev_radar.issues issue ON issue.tool_id = $1 AND issue.issue_number = reference."issueNumber"
       WHERE issue.state = 'closed' AND issue.state_reason = 'completed' AND issue.fixed_in_version IS NULL
         AND issue.created_at < reference."publishedAt"
       ORDER BY issue.id, reference."publishedAt"
     ) AS fix
     WHERE issue.id = fix.id`,
    [toolId, JSON.stringify(references)],
  );
}

export function countReportsByVersion(
  manager: EntityManager,
  toolId: string,
  since: Date,
  reportWindowMilliseconds: number,
): Promise<VersionReportCounts[]> {
  return manager.query(
    `SELECT release.version, release.published_at AS "publishedAt",
            count(issue.id) FILTER (WHERE issue.kind = 'bug')::integer AS "bugReports",
            count(issue.id) FILTER (WHERE issue.kind = 'regression')::integer AS "regressionReports"
     FROM ai_dev_radar.releases release
     LEFT JOIN ai_dev_radar.issues issue
       ON issue.tool_id = release.tool_id AND issue.affected_version = release.version AND NOT issue.is_duplicate
       AND issue.created_at >= release.published_at
       AND issue.created_at < release.published_at + $3 * interval '1 millisecond'
     WHERE release.tool_id = $1 AND release.version IS NOT NULL AND NOT release.is_prerelease
       AND release.published_at >= $2
     GROUP BY release.id`,
    [toolId, since, reportWindowMilliseconds],
  );
}

export async function findIssueLoadCompletion(manager: EntityManager, toolId: string): Promise<Date | null> {
  const rows: Array<{ lastSuccessAt: Date | null }> = await manager.query(
    `SELECT last_success_at AS "lastSuccessAt" FROM ai_dev_radar.source_state
     WHERE tool_id = $1 AND source_type = 'github_issues_initial'`,
    [toolId],
  );
  return rows[0]?.lastSuccessAt ?? null;
}

export async function saveVersionSignals(
  manager: EntityManager,
  toolId: string,
  day: string,
  signals: readonly VersionSignal[],
): Promise<void> {
  if (signals.length === 0) return;
  await manager.query(
    `INSERT INTO ai_dev_radar.daily_signals (day, tool_id, version, signal, bug_reports, regression_reports)
     SELECT $1, $2, version, code, "bugReports", "regressionReports"
     FROM jsonb_to_recordset($3::jsonb) AS incoming(
       version text, code text, "bugReports" integer, "regressionReports" integer)
     ON CONFLICT (day, tool_id, version) DO UPDATE
       SET signal = EXCLUDED.signal, bug_reports = EXCLUDED.bug_reports,
           regression_reports = EXCLUDED.regression_reports`,
    [day, toolId, JSON.stringify(signals)],
  );
}
