import { Column, Entity, PrimaryColumn } from 'typeorm';

@Entity({ name: 'source_state', schema: 'ai_dev_radar' })
export class RadarSourceState {
  @PrimaryColumn({ name: 'tool_id', type: 'varchar', length: 40 })
  toolId!: string;

  @PrimaryColumn({ name: 'source_type', type: 'varchar', length: 30 })
  sourceType!: string;

  @Column({ name: 'cursor_at', type: 'timestamptz', nullable: true })
  cursorAt!: Date | null;

  @Column({ name: 'next_page', type: 'integer', nullable: true })
  nextPage!: number | null;

  @Column({ type: 'text', nullable: true })
  etag!: string | null;

  @Column({ name: 'lease_owner', type: 'uuid', nullable: true })
  leaseOwner!: string | null;

  @Column({ name: 'lease_until', type: 'timestamptz', nullable: true })
  leaseUntil!: Date | null;

  @Column({ name: 'retry_after_at', type: 'timestamptz', nullable: true })
  retryAfterAt!: Date | null;

  @Column({ name: 'last_attempt_at', type: 'timestamptz', nullable: true })
  lastAttemptAt!: Date | null;

  @Column({ name: 'last_success_at', type: 'timestamptz', nullable: true })
  lastSuccessAt!: Date | null;

  @Column({ name: 'consecutive_failures', type: 'integer', default: 0 })
  consecutiveFailures!: number;

  @Column({ name: 'last_error_code', type: 'varchar', length: 60, nullable: true })
  lastErrorCode!: string | null;
}
