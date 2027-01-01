import { EntityManager } from 'typeorm';

export async function saveChannelVersions(
  manager: EntityManager,
  toolId: string,
  versions: ReadonlyMap<string, string>,
  observedAt: Date,
): Promise<void> {
  const latestChanges: Array<{ channel: string; version: string }> = await manager.query(
    `SELECT DISTINCT ON (channel) channel, version FROM ai_dev_radar.channel_changes
     WHERE tool_id = $1 ORDER BY channel, observed_at DESC`,
    [toolId],
  );
  const knownVersions = new Map(latestChanges.map(({ channel, version }) => [channel, version]));
  for (const [channel, version] of versions) {
    if (knownVersions.get(channel) === version) continue;
    await manager.query(
      'INSERT INTO ai_dev_radar.channel_changes (tool_id, channel, observed_at, version) VALUES ($1, $2, $3, $4)',
      [toolId, channel, observedAt, version],
    );
  }
}
