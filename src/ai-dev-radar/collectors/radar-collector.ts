import { RadarJob } from '../configuration/radar-intervals';

export type RadarCollectionOutcome = 'succeeded' | 'partial' | 'skipped' | 'deferred';

export interface RadarCollector {
  readonly toolId: string;
  readonly job: RadarJob;
  readonly sourceType: string;
  collect(signal: AbortSignal): Promise<RadarCollectionOutcome>;
}

export interface RadarCollectorResult {
  readonly toolId: string;
  readonly job: RadarJob;
  readonly sourceType: string;
  readonly outcome: RadarCollectionOutcome | 'failed' | 'timed_out';
}
