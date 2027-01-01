import { EntityManager } from 'typeorm';

export interface ReleaseRecord {
  readonly toolId: string;
  readonly externalId: string;
  readonly version: string | null;
  readonly title: string;
  readonly isPrerelease: boolean;
  readonly publishedAt: string;
  readonly notes: string | null;
  readonly sourceUrl: string;
}

export async function saveReleases(manager: EntityManager, releases: readonly ReleaseRecord[]): Promise<void> {
  const uniqueReleases = new Map(releases.map((release) => [release.externalId, release]));
  if (uniqueReleases.size === 0) return;
  await manager.query(
    `INSERT INTO ai_dev_radar.releases AS stored
       (tool_id, external_id, version, title, is_prerelease, published_at, notes, source_url)
     SELECT "toolId", "externalId", version, title, "isPrerelease", "publishedAt", notes, "sourceUrl"
     FROM jsonb_to_recordset($1::jsonb) AS incoming(
       "toolId" text, "externalId" text, version text, title text, "isPrerelease" boolean,
       "publishedAt" timestamptz, notes text, "sourceUrl" text)
     ON CONFLICT (tool_id, external_id) DO UPDATE
       SET version = EXCLUDED.version, title = EXCLUDED.title, is_prerelease = EXCLUDED.is_prerelease,
           published_at = EXCLUDED.published_at, notes = EXCLUDED.notes, source_url = EXCLUDED.source_url,
           updated_at = now()
       WHERE (stored.version, stored.title, stored.is_prerelease, stored.published_at, stored.notes, stored.source_url)
         IS DISTINCT FROM (EXCLUDED.version, EXCLUDED.title, EXCLUDED.is_prerelease, EXCLUDED.published_at,
           EXCLUDED.notes, EXCLUDED.source_url)`,
    [JSON.stringify([...uniqueReleases.values()])],
  );
}
