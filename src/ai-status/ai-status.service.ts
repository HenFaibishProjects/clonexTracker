import { Injectable, Logger } from '@nestjs/common';
import { HttpService } from '@nestjs/axios';
import { DataSource, EntityManager } from 'typeorm';
import { checkProvider, ProviderCheck } from './ai-status.monitor';
import { isConfirmed, legacyStatus, PROVIDERS, STATUS_BY_SEVERITY, Status } from './ai-status.providers';
import { monitoringIntervalMs, monitoringSlot } from './ai-status.settings';

const DAY_MS = 86_400_000;
const MONITOR_LOCK = [76021, 1];

interface LatestRow {
  provider: string;
  checked_at: Date | null;
  slot_at: Date | null;
  status: Status | null;
  description: string | null;
  response_time_ms: number | null;
  retry_after_at: Date | null;
  last_success_at: Date | null;
  last_success_status: Status | null;
  last_success_response_time_ms: number | null;
  legacy_id: number | null;
  legacy_checked_at: Date | null;
  legacy_status: Status | null;
  legacy_latency_ms: number | null;
}

interface HistoryRow {
  provider: string;
  date: string;
  severity: number;
  checks: number;
  successful_checks: number;
  operational_checks: number;
  avg_latency: number | null;
  response_samples: number;
  response_time_sum_ms: number;
}

export interface DailyProviderStatus extends Omit<HistoryRow, 'provider' | 'severity'> {
  status: string;
  status_detail: Status;
  avg_response_time_ms: number | null;
}

@Injectable()
export class AiStatusService {
  private readonly logger = new Logger(AiStatusService.name);
  private running = false;
  readonly intervalMs = monitoringIntervalMs();

  constructor(private readonly http: HttpService, private readonly dataSource: DataSource) {}

  async checkAndStoreAll(slot = monitoringSlot(Date.now(), this.intervalMs)): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      await this.dataSource.transaction(async manager => {
        const [{ acquired }] = await manager.query(
          'SELECT pg_try_advisory_xact_lock($1::int, $2::int) AS acquired', MONITOR_LOCK,
        );
        if (!acquired) return;

        const current: Array<{ provider: string; slot_at: Date; retry_after_at: Date | null }> =
          await manager.query('SELECT provider, slot_at, retry_after_at FROM public.ai_status_current');
        const byProvider = new Map(current.map(row => [row.provider, row]));
        const now = Date.now();
        const due = PROVIDERS.filter(provider => {
          const row = byProvider.get(provider.id);
          return 'url' in provider && (!row || (row.slot_at.getTime() < slot
            && (!row.retry_after_at || row.retry_after_at.getTime() <= now)));
        });
        const checks = await Promise.all(due.map(provider => checkProvider(this.http, provider)));
        for (const check of checks) {
          if (!check) continue;
          if (!isConfirmed(check.status)) this.logger.warn(`[${check.provider}] ${check.description}`);
          await this.store(manager, new Date(slot), check);
        }
      });
    } finally {
      this.running = false;
    }
  }

  private async store(manager: EntityManager, slot: Date, check: ProviderCheck): Promise<void> {
    const success = isConfirmed(check.status);
    await manager.query(`
      INSERT INTO public.ai_status_current AS current
        (provider, slot_at, checked_at, status, description, response_time_ms, retry_after_at,
         last_success_at, last_success_status, last_success_response_time_ms)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
      ON CONFLICT (provider) DO UPDATE SET
        slot_at = EXCLUDED.slot_at,
        checked_at = EXCLUDED.checked_at,
        status = EXCLUDED.status,
        description = EXCLUDED.description,
        response_time_ms = EXCLUDED.response_time_ms,
        retry_after_at = EXCLUDED.retry_after_at,
        last_success_at = COALESCE(EXCLUDED.last_success_at, current.last_success_at),
        last_success_status = COALESCE(EXCLUDED.last_success_status, current.last_success_status),
        last_success_response_time_ms = CASE WHEN EXCLUDED.last_success_at IS NULL
          THEN current.last_success_response_time_ms ELSE EXCLUDED.last_success_response_time_ms END
    `, [check.provider, slot, check.checkedAt, check.status, check.description,
      check.responseTimeMs, check.retryAfter, success ? check.checkedAt : null,
      success ? check.status : null, success ? check.responseTimeMs : null]);

    await manager.query(`
      INSERT INTO public.ai_status_daily AS daily
        (day, provider, severity, checks, successful_checks, operational_checks,
         response_time_sum_ms, response_samples)
      VALUES (($1::timestamptz AT TIME ZONE 'UTC')::date, $2, $3, 1, $4, $5, $6, $7)
      ON CONFLICT (day, provider) DO UPDATE SET
        severity = GREATEST(daily.severity, EXCLUDED.severity),
        checks = daily.checks + EXCLUDED.checks,
        successful_checks = daily.successful_checks + EXCLUDED.successful_checks,
        operational_checks = daily.operational_checks + EXCLUDED.operational_checks,
        response_time_sum_ms = daily.response_time_sum_ms + EXCLUDED.response_time_sum_ms,
        response_samples = daily.response_samples + EXCLUDED.response_samples
    `, [check.checkedAt, check.provider, STATUS_BY_SEVERITY.indexOf(check.status),
      Number(success), Number(check.status === 'operational'),
      check.responseTimeMs ?? 0, Number(check.responseTimeMs !== null)]);
  }

  async getLatest() {
    const rows: LatestRow[] = await this.dataSource.query(`
      SELECT provider.id AS provider, current.checked_at, current.slot_at, current.status, current.description,
             current.response_time_ms, current.retry_after_at, current.last_success_at,
             current.last_success_status, current.last_success_response_time_ms,
             legacy.id AS legacy_id, legacy.checked_at AS legacy_checked_at,
             legacy.status AS legacy_status, legacy.latency_ms AS legacy_latency_ms
      FROM unnest($1::text[]) AS provider(id)
      LEFT JOIN public.ai_status_current current ON current.provider = provider.id
      LEFT JOIN LATERAL (
        SELECT id, checked_at, status, latency_ms
        FROM public.ai_status_checks AS previous
        WHERE previous.provider = provider.id AND previous.status IN ('operational', 'degraded', 'outage')
          AND current.last_success_at IS NULL
        ORDER BY checked_at DESC, id DESC
        LIMIT 1
      ) legacy ON true
    `, [PROVIDERS.map(p => p.id)]);

    const now = Date.now();
    const next = new Date(monitoringSlot(now, this.intervalMs) + this.intervalMs);
    const completed = Math.max(0, ...rows.map(row => row.slot_at?.getTime() ?? 0));
    const rowsByProvider = new Map(rows.map(row => [row.provider, row]));
    return PROVIDERS.map(provider => {
      const row = rowsByProvider.get(provider.id);
      const monitoring = 'url' in provider;
      const lastSuccessAt = monitoring ? row?.last_success_at ?? row?.legacy_checked_at ?? null : null;
      const stale = lastSuccessAt !== null &&
        (!row?.last_success_at || now - lastSuccessAt.getTime() >= 2 * this.intervalMs);
      const status: Status = monitoring ? row?.status ?? 'unknown' : 'unsupported';
      const description = monitoring ? row?.description ?? 'Awaiting a validated status check.' : provider.unsupportedReason;
      const measured = monitoring ? row?.response_time_ms ?? null : null;
      return {
        id: monitoring ? row?.legacy_id ?? null : null,
        provider: provider.id,
        status: legacyStatus(status, stale && isConfirmed(status)),
        checked_at: monitoring ? row?.checked_at ?? null : null,
        latency_ms: stale ? null : measured,
        description,
        status_detail: status,
        response_time_ms: measured,
        monitoring: monitoring ? 'monitored' : 'unsupported',
        source: provider.source,
        retry_after_at: monitoring ? row?.retry_after_at ?? null : null,
        last_successful_check: lastSuccessAt ? {
          checked_at: lastSuccessAt,
          status: row?.last_success_status ?? row?.legacy_status,
          response_time_ms: row?.last_success_at ? row.last_success_response_time_ms : row?.legacy_latency_ms ?? null,
          legacy: !row?.last_success_at,
        } : null,
        stale,
        stale_after_ms: 2 * this.intervalMs,
        monitoring_interval_ms: this.intervalMs,
        next_check_at: next,
        last_completed_slot_at: completed ? new Date(completed) : null,
        server_time: new Date(now),
      };
    });
  }

  async getHistory(days = 30): Promise<Record<string, DailyProviderStatus[]>> {
    const window = Number.isFinite(days) ? Math.max(1, Math.min(366, Math.floor(days))) : 30;
    const todayUtc = Math.floor(Date.now() / DAY_MS) * DAY_MS;
    const since = new Date(todayUtc - (window - 1) * DAY_MS);
    const rows: HistoryRow[] = await this.dataSource.query(`
      WITH daily AS (
        SELECT day, provider, severity, checks, successful_checks, operational_checks,
               response_time_sum_ms, response_samples
        FROM public.ai_status_daily
        WHERE day >= ($1::timestamptz AT TIME ZONE 'UTC')::date
        UNION ALL
        SELECT (checked_at AT TIME ZONE 'UTC')::date AS day, provider,
               MAX(COALESCE(array_position($2::text[], status) - 1, 1)) AS severity,
               COUNT(*), COUNT(*) FILTER (WHERE status IN ('operational', 'degraded', 'outage')),
               COUNT(*) FILTER (WHERE status = 'operational'),
               COALESCE(SUM(latency_ms) FILTER (WHERE status IN ('operational', 'degraded', 'outage')), 0),
               COUNT(latency_ms) FILTER (WHERE status IN ('operational', 'degraded', 'outage'))
        FROM public.ai_status_checks
        WHERE checked_at >= $1 AND provider = ANY($3::text[])
        GROUP BY 1, 2
      )
      SELECT provider, to_char(day, 'YYYY-MM-DD') AS date, MAX(severity)::int AS severity,
             SUM(checks)::int AS checks, SUM(successful_checks)::int AS successful_checks,
             SUM(operational_checks)::int AS operational_checks,
             SUM(response_samples)::int AS response_samples, SUM(response_time_sum_ms)::float8 AS response_time_sum_ms,
             ROUND(SUM(response_time_sum_ms) / NULLIF(SUM(response_samples)::numeric, 0))::int AS avg_latency
      FROM daily
      GROUP BY provider, day
      ORDER BY provider, day
    `, [since, STATUS_BY_SEVERITY, PROVIDERS.map(p => p.id)]);
    const result: Record<string, DailyProviderStatus[]> = {};
    for (const row of rows) {
      const { provider, severity, ...history } = row;
      const status = STATUS_BY_SEVERITY[severity] ?? 'unknown';
      (result[provider] ??= []).push({
        ...history,
        status: legacyStatus(status), status_detail: status, avg_response_time_ms: row.avg_latency,
      });
    }
    return result;
  }
}
