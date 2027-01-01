import { Column, Entity, Index, PrimaryGeneratedColumn, Unique } from 'typeorm';

@Entity({ name: 'issues', schema: 'ai_dev_radar' })
@Unique('issues_tool_number_key', ['toolId', 'issueNumber'])
@Index('issues_tool_index', ['toolId', 'kind', 'updatedAt'])
@Index('issues_version_index', ['toolId', 'affectedVersion'], { where: 'affected_version IS NOT NULL' })
export class RadarIssue {
  @PrimaryGeneratedColumn('identity', { type: 'bigint', generatedIdentity: 'BY DEFAULT' })
  id!: string;

  @Column({ name: 'tool_id', type: 'varchar', length: 40 })
  toolId!: string;

  @Column({ name: 'issue_number', type: 'integer' })
  issueNumber!: number;

  @Column({ type: 'varchar', length: 500 })
  title!: string;

  @Column({ name: 'source_url', type: 'text' })
  sourceUrl!: string;

  @Column({ type: 'varchar', length: 20 })
  state!: string;

  @Column({ name: 'state_reason', type: 'varchar', length: 30, nullable: true })
  stateReason!: string | null;

  @Column({ type: 'text', array: true, default: () => "'{}'" })
  labels!: string[];

  @Column({ type: 'varchar', length: 20 })
  kind!: string;

  @Column({ name: 'evidence_level', type: 'varchar', length: 20 })
  evidenceLevel!: string;

  @Column({ name: 'classification_rule', type: 'varchar', length: 80 })
  classificationRule!: string;

  @Column({ name: 'evidence_rule', type: 'varchar', length: 80, default: 'none' })
  evidenceRule!: string;

  @Column({ name: 'is_duplicate', type: 'boolean', default: false })
  isDuplicate!: boolean;

  @Column({ name: 'affected_version', type: 'varchar', length: 80, nullable: true })
  affectedVersion!: string | null;

  @Column({ name: 'last_working_version', type: 'varchar', length: 80, nullable: true })
  lastWorkingVersion!: string | null;

  @Column({ name: 'fixed_in_version', type: 'varchar', length: 80, nullable: true })
  fixedInVersion!: string | null;

  @Column({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @Column({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;

  @Column({ name: 'closed_at', type: 'timestamptz', nullable: true })
  closedAt!: Date | null;
}
