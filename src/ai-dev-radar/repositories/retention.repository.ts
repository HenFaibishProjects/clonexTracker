import { EntityManager } from 'typeorm';

export async function deletePrereleasesBefore(manager: EntityManager, before: Date, batchSize: number): Promise<number> {
  return deleteBatch(
    manager,
    `DELETE FROM ai_dev_radar.releases WHERE id IN (
       SELECT id FROM ai_dev_radar.releases WHERE is_prerelease AND published_at < $1 LIMIT $2)`,
    [before, batchSize],
  );
}

export async function deleteIssuesBefore(manager: EntityManager, before: Date, batchSize: number): Promise<number> {
  return deleteBatch(
    manager,
    `DELETE FROM ai_dev_radar.issues WHERE id IN (
       SELECT id FROM ai_dev_radar.issues WHERE updated_at < $1 LIMIT $2)`,
    [before, batchSize],
  );
}

async function deleteBatch(manager: EntityManager, query: string, parameters: readonly unknown[]): Promise<number> {
  const result: [unknown[], number] = await manager.query(query, [...parameters]);
  return result[1];
}
