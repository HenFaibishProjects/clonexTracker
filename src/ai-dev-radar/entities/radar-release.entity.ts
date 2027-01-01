import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn, Unique, UpdateDateColumn } from 'typeorm';

@Entity({ name: 'releases', schema: 'ai_dev_radar' })
@Unique('releases_tool_external_key', ['toolId', 'externalId'])
@Index('releases_timeline_index', ['publishedAt', 'id'])
@Index('releases_tool_index', ['toolId', 'isPrerelease', 'publishedAt'])
export class RadarRelease {
  @PrimaryGeneratedColumn('identity', { type: 'bigint', generatedIdentity: 'BY DEFAULT' })
  id!: string;

  @Column({ name: 'tool_id', type: 'varchar', length: 40 })
  toolId!: string;

  @Column({ name: 'external_id', type: 'varchar', length: 300 })
  externalId!: string;

  @Column({ type: 'varchar', length: 80, nullable: true })
  version!: string | null;

  @Column({ type: 'varchar', length: 500 })
  title!: string;

  @Column({ name: 'is_prerelease', type: 'boolean', default: false })
  isPrerelease!: boolean;

  @Column({ name: 'published_at', type: 'timestamptz' })
  publishedAt!: Date;

  @Column({ type: 'text', nullable: true })
  notes!: string | null;

  @Column({ name: 'source_url', type: 'text' })
  sourceUrl!: string;

  @CreateDateColumn({ name: 'first_seen_at', type: 'timestamptz' })
  firstSeenAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}
