import { Column, Entity, PrimaryColumn } from 'typeorm';

@Entity({ name: 'daily_signals', schema: 'ai_dev_radar' })
export class RadarDailySignal {
  @PrimaryColumn({ type: 'date' })
  day!: string;

  @PrimaryColumn({ name: 'tool_id', type: 'varchar', length: 40 })
  toolId!: string;

  @PrimaryColumn({ type: 'varchar', length: 80 })
  version!: string;

  @Column({ type: 'varchar', length: 30 })
  signal!: string;

  @Column({ name: 'bug_reports', type: 'integer', nullable: true })
  bugReports!: number | null;

  @Column({ name: 'regression_reports', type: 'integer', nullable: true })
  regressionReports!: number | null;
}
