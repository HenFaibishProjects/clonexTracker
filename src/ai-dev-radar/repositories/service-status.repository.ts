import { EntityManager } from 'typeorm';

export interface ServiceStatusRecord {
  readonly status: string;
  readonly description: string;
}

export async function saveServiceStatus(
  manager: EntityManager,
  toolId: string,
  current: ServiceStatusRecord,
  observedAt: Date,
): Promise<void> {
  const openPeriods: ServiceStatusRecord[] = await manager.query(
    'SELECT status, description FROM ai_dev_radar.service_status_changes WHERE tool_id = $1 AND ended_at IS NULL',
    [toolId],
  );
  const [known] = openPeriods;
  if (known?.status === current.status && known.description === current.description) return;

  await manager.query(
    'UPDATE ai_dev_radar.service_status_changes SET ended_at = $2 WHERE tool_id = $1 AND ended_at IS NULL',
    [toolId, observedAt],
  );
  await manager.query(
    `INSERT INTO ai_dev_radar.service_status_changes (tool_id, started_at, status, description)
     VALUES ($1, $2, $3, $4)`,
    [toolId, observedAt, current.status, current.description],
  );
}
