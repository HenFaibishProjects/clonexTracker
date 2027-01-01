import { RadarJob } from '../configuration/radar-intervals';

export interface RadarCollector {
  readonly toolId: string;
  readonly job: RadarJob;
  collect(signal: AbortSignal): Promise<void>;
}

export interface RadarCollectorResult {
  readonly toolId: string;
  readonly job: RadarJob;
  readonly outcome: 'succeeded' | 'failed' | 'timed_out';
}
