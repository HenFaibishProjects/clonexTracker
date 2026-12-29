const MINUTE_MS = 60_000;

export function monitoringIntervalMs(value = process.env.AI_STATUS_INTERVAL_MINUTES): number {
  const minutes = Number(value);
  return Number.isInteger(minutes) && minutes >= 5 && minutes <= 1440 ? minutes * MINUTE_MS : 5 * MINUTE_MS;
}

export function monitoringSlot(time: number, intervalMs: number): number {
  return Math.floor(time / intervalMs) * intervalMs;
}
