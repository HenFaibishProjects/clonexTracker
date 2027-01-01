import { Column, Entity, PrimaryColumn } from 'typeorm';

@Entity({ name: 'service_status_changes', schema: 'ai_dev_radar' })
export class RadarServiceStatusChange {
  @PrimaryColumn({ name: 'tool_id', type: 'varchar', length: 40 })
  toolId!: string;

  @PrimaryColumn({ name: 'started_at', type: 'timestamptz' })
  startedAt!: Date;

  @Column({ name: 'ended_at', type: 'timestamptz', nullable: true })
  endedAt!: Date | null;

  @Column({ type: 'varchar', length: 30 })
  status!: string;

  @Column({ type: 'varchar', length: 300 })
  description!: string;
}
