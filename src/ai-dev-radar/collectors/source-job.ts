import { randomUUID } from 'node:crypto';
import { RadarJob } from '../configuration/radar-intervals';
import { RadarCollectionError, RadarRequestDeferredError } from '../radar-error';
import { describeFailure, RadarLogger } from '../radar-logger';
import { SourceLease, SourceState, SourceStateRepository } from '../repositories/source-state.repository';
import { RadarCollectionOutcome, RadarCollector } from './radar-collector';
import { SourceCollector } from './source-collector';

const MINUTE_MILLISECONDS = 60_000;
const LEASE_MILLISECONDS = 5 * MINUTE_MILLISECONDS;
const MAXIMUM_BACKOFF_MILLISECONDS = 60 * MINUTE_MILLISECONDS;
const FAILURES_BEFORE_WARNING = 3;

export interface SourceJobDefinition {
  readonly toolId: string;
  readonly job: RadarJob;
  readonly sourceType: string;
  readonly intervalMinutes: number | 'once';
  readonly requiredSourceTypes: readonly string[];
  readonly collector: SourceCollector;
}

export interface SourceJobOptions {
  readonly ignoresSchedule: boolean;
  readonly now: () => number;
}

export function isDue(state: SourceState | null, intervalMinutes: number | 'once', now: number): boolean {
  if (state === null || state.lastSuccessAt === null) return true;
  if (intervalMinutes === 'once') return false;
  if (state.consecutiveFailures > 0) return true;
  const intervalMilliseconds = intervalMinutes * MINUTE_MILLISECONDS;
  const currentSlot = Math.floor(now / intervalMilliseconds);
  return currentSlot > Math.floor(state.lastSuccessAt.getTime() / intervalMilliseconds);
}

export class SourceJob implements RadarCollector {
  readonly toolId: string;
  readonly job: RadarJob;
  readonly sourceType: string;

  constructor(
    private readonly definition: SourceJobDefinition,
    private readonly states: SourceStateRepository,
    private readonly logger: RadarLogger,
    private readonly options: SourceJobOptions = { ignoresSchedule: false, now: Date.now },
  ) {
    this.toolId = definition.toolId;
    this.job = definition.job;
    this.sourceType = definition.sourceType;
  }

  async collect(signal: AbortSignal): Promise<RadarCollectionOutcome> {
    if (!this.canRun(await this.states.find(this.definition)) || !(await this.areRequirementsMet())) return 'skipped';

    signal.throwIfAborted();
    const lease: SourceLease = { toolId: this.toolId, sourceType: this.sourceType, owner: randomUUID() };
    const state = await this.states.claim(lease, LEASE_MILLISECONDS);
    if (state === null) return 'skipped';
    if (!this.canRun(state)) {
      await this.states.release(lease);
      return 'skipped';
    }

    try {
      return await this.runWithLease(lease, state, signal);
    } catch (error) {
      return await this.handleFailure(lease, state, signal.aborted ? signal.reason : error);
    }
  }

  private async runWithLease(
    lease: SourceLease,
    state: SourceState,
    signal: AbortSignal,
  ): Promise<RadarCollectionOutcome> {
    const startedAt = new Date(this.options.now());
    const outcome = await this.definition.collector.collect({
      toolId: this.toolId,
      state,
      startedAt,
      signal,
      logger: this.logger,
      saveProgress: async (progress, write = async () => undefined): Promise<void> => {
        signal.throwIfAborted();
        await this.states.saveProgress(lease, progress, write);
      },
    });
    signal.throwIfAborted();
    if (outcome === 'partial') await this.states.pause(lease);
    else await this.states.complete(lease, startedAt);

    const duration = this.options.now() - startedAt.getTime();
    this.logger.log(`AI Dev Radar ${this.sourceType} for ${this.toolId}: ${outcome} in ${duration} ms.`);
    return outcome;
  }

  private async handleFailure(lease: SourceLease, state: SourceState, error: unknown): Promise<RadarCollectionOutcome> {
    const code = describeFailure(error);
    if (error instanceof RadarRequestDeferredError || code === 'INTERRUPTED') {
      await this.states.release(lease);
      this.logger.log(`AI Dev Radar ${this.sourceType} for ${this.toolId} is waiting (${code}).`);
      return 'deferred';
    }

    const failures = state.consecutiveFailures + 1;
    const backoff = Math.min(MINUTE_MILLISECONDS * 2 ** (failures - 1), MAXIMUM_BACKOFF_MILLISECONDS);
    const requestedRetry = error instanceof RadarCollectionError ? error.retryAt?.getTime() ?? 0 : 0;
    await this.states.fail(lease, code, new Date(Math.max(this.options.now() + backoff, requestedRetry)));
    if (failures >= FAILURES_BEFORE_WARNING) {
      this.logger.warn(`AI Dev Radar ${this.sourceType} for ${this.toolId} has failed ${failures} times in a row.`);
    }
    throw error;
  }

  private canRun(state: SourceState | null): boolean {
    const now = this.options.now();
    if (state?.retryAfterAt && state.retryAfterAt.getTime() > now) return false;
    return this.options.ignoresSchedule || isDue(state, this.definition.intervalMinutes, now);
  }

  private async areRequirementsMet(): Promise<boolean> {
    const { toolId, requiredSourceTypes } = this.definition;
    for (const sourceType of requiredSourceTypes) {
      const requiredState = await this.states.find({ toolId, sourceType });
      if (requiredState === null || requiredState.lastSuccessAt === null) return false;
    }
    return true;
  }
}
