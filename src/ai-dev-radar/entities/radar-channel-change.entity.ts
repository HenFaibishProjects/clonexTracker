import { Column, Entity, PrimaryColumn } from 'typeorm';

@Entity({ name: 'channel_changes', schema: 'ai_dev_radar' })
export class RadarChannelChange {
  @PrimaryColumn({ name: 'tool_id', type: 'varchar', length: 40 })
  toolId!: string;

  @PrimaryColumn({ type: 'varchar', length: 40 })
  channel!: string;

  @PrimaryColumn({ name: 'observed_at', type: 'timestamptz' })
  observedAt!: Date;

  @Column({ type: 'varchar', length: 80 })
  version!: string;
}
