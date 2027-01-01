import { EntityManager } from 'typeorm';
import { RadarLogger } from '../radar-logger';
import { SourceProgress, SourceState } from '../repositories/source-state.repository';

export type SourceOutcome = 'succeeded' | 'partial';

export interface SourceCollection {
  readonly toolId: string;
  readonly state: SourceState;
  readonly startedAt: Date;
  readonly signal: AbortSignal;
  readonly logger: RadarLogger;
  saveProgress(progress: SourceProgress, write?: (manager: EntityManager) => Promise<void>): Promise<void>;
}

export interface SourceCollector {
  collect(collection: SourceCollection): Promise<SourceOutcome>;
}
