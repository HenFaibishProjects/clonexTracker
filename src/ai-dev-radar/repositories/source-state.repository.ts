import { DataSource, EntityManager } from 'typeorm';
import { RateLimitStore, RateLimitWait } from '../http/rate-limit-gate';
import { RadarCollectionError } from '../radar-error';

const RATE_LIMIT_TOOL_ID = '_rate_limit';

export interface SourceKey {
  readonly toolId: string;
  readonly sourceType: string;
}

export interface SourceState {
  readonly cursorAt: Date | null;
  readonly nextPage: number | null;
  readonly etag: string | null;
  readonly retryAfterAt: Date | null;
  readonly lastSuccessAt: Date | null;
  readonly consecutiveFailures: number;
}

export type SourceProgress = Pick<SourceState, 'cursorAt' | 'nextPage' | 'etag'>;

export interface SourceLease extends SourceKey {
  readonly owner: string;
}

const STATE_COLUMNS = `
  cursor_at AS "cursorAt", next_page AS "nextPage", etag, retry_after_at AS "retryAfterAt",
  last_success_at AS "lastSuccessAt", consecutive_failures AS "consecutiveFailures"`;

export class SourceStateRepository implements RateLimitStore {
  constructor(private readonly dataSource: DataSource) {}

  async find({ toolId, sourceType }: SourceKey): Promise<SourceState | null> {
    const rows: SourceState[] = await this.dataSource.query(
      `SELECT ${STATE_COLUMNS} FROM ai_dev_radar.source_state WHERE tool_id = $1 AND source_type = $2`,
      [toolId, sourceType],
    );
    return rows[0] ?? null;
  }

  async claim(lease: SourceLease, leaseMilliseconds: number): Promise<SourceState | null> {
    const rows: SourceState[] = await this.dataSource.query(
      `INSERT INTO ai_dev_radar.source_state AS state (tool_id, source_type, lease_owner, lease_until, last_attempt_at)
       VALUES ($1, $2, $3, now() + $4 * interval '1 millisecond', now())
       ON CONFLICT (tool_id, source_type) DO UPDATE
         SET lease_owner = EXCLUDED.lease_owner, lease_until = EXCLUDED.lease_until,
             last_attempt_at = EXCLUDED.last_attempt_at
         WHERE state.lease_until IS NULL OR state.lease_until <= now()
       RETURNING ${STATE_COLUMNS}`,
      [lease.toolId, lease.sourceType, lease.owner, leaseMilliseconds],
    );
    return rows[0] ?? null;
  }

  async saveProgress(
    lease: SourceLease,
    progress: SourceProgress,
    write: (manager: EntityManager) => Promise<void>,
  ): Promise<void> {
    await this.dataSource.transaction(async (manager) => {
      const held: unknown[] = await manager.query(
        `SELECT 1 FROM ai_dev_radar.source_state
         WHERE tool_id = $1 AND source_type = $2 AND lease_owner = $3 AND lease_until > now() FOR UPDATE`,
        [lease.toolId, lease.sourceType, lease.owner],
      );
      if (held.length === 0) throw new RadarCollectionError('LEASE_LOST');
      await write(manager);
      await manager.query(
        `UPDATE ai_dev_radar.source_state SET cursor_at = $3, next_page = $4, etag = $5
         WHERE tool_id = $1 AND source_type = $2`,
        [lease.toolId, lease.sourceType, progress.cursorAt, progress.nextPage, progress.etag],
      );
    });
  }

  async complete(lease: SourceLease, succeededAt: Date): Promise<void> {
    await this.finish(
      lease,
      'last_success_at = $4, retry_after_at = NULL, consecutive_failures = 0, last_error_code = NULL',
      [succeededAt],
    );
  }

  async fail(lease: SourceLease, errorCode: string, retryAt: Date): Promise<void> {
    await this.finish(
      lease,
      'last_error_code = $4, retry_after_at = $5, consecutive_failures = consecutive_failures + 1',
      [errorCode, retryAt],
    );
  }

  async pause(lease: SourceLease): Promise<void> {
    await this.finish(lease, 'retry_after_at = NULL, consecutive_failures = 0, last_error_code = NULL', []);
  }

  async release(lease: SourceLease): Promise<void> {
    await this.finish(lease, 'retry_after_at = NULL', []);
  }

  async readWaits(): Promise<RateLimitWait[]> {
    return this.dataSource.query(
      `SELECT source_type AS scope, retry_after_at AS "retryAt", consecutive_failures AS "consecutiveLimits"
       FROM ai_dev_radar.source_state WHERE tool_id = $1`,
      [RATE_LIMIT_TOOL_ID],
    );
  }

  async saveWait({ scope, retryAt, consecutiveLimits }: RateLimitWait): Promise<void> {
    await this.dataSource.query(
      `INSERT INTO ai_dev_radar.source_state (tool_id, source_type, retry_after_at, consecutive_failures, last_attempt_at)
       VALUES ($1, $2, $3, $4, now())
       ON CONFLICT (tool_id, source_type) DO UPDATE
         SET retry_after_at = EXCLUDED.retry_after_at, consecutive_failures = EXCLUDED.consecutive_failures,
             last_attempt_at = EXCLUDED.last_attempt_at`,
      [RATE_LIMIT_TOOL_ID, scope, retryAt, consecutiveLimits],
    );
  }

  private async finish(lease: SourceLease, assignments: string, values: readonly unknown[]): Promise<void> {
    await this.dataSource.query(
      `UPDATE ai_dev_radar.source_state SET lease_owner = NULL, lease_until = NULL, ${assignments}
       WHERE tool_id = $1 AND source_type = $2 AND lease_owner = $3`,
      [lease.toolId, lease.sourceType, lease.owner, ...values],
    );
  }
}
