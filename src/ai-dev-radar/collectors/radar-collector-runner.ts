import { setTimeout as wait } from 'node:timers/promises';
import { RadarCollectionError } from '../radar-error';
import { describeFailure, RadarLogger } from '../radar-logger';
import { RadarCollector, RadarCollectorResult } from './radar-collector';

export interface CollectorRunLimits {
  readonly collectorMilliseconds: number;
  readonly abortGraceMilliseconds: number;
  readonly runMilliseconds: number;
}

export const DEFAULT_RUN_LIMITS: CollectorRunLimits = {
  collectorMilliseconds: 120_000,
  abortGraceMilliseconds: 5_000,
  runMilliseconds: 420_000,
};

export class RadarCollectorRunner {
  constructor(
    private readonly logger: RadarLogger,
    private readonly limits: CollectorRunLimits = DEFAULT_RUN_LIMITS,
  ) {}

  async runAll(
    collectors: readonly RadarCollector[],
    shutdown: AbortSignal = new AbortController().signal,
  ): Promise<RadarCollectorResult[]> {
    const results: RadarCollectorResult[] = [];
    const startedAt = performance.now();
    for (const collector of collectors) {
      if (shutdown.aborted) break;
      if (performance.now() - startedAt >= this.limits.runMilliseconds) {
        this.logger.warn('AI Dev Radar reached its run time limit. Remaining work continues in the next run.');
        break;
      }
      results.push(await this.runOne(collector, shutdown));
    }
    return results;
  }

  private async runOne(collector: RadarCollector, shutdown: AbortSignal): Promise<RadarCollectorResult> {
    const { toolId, job, sourceType } = collector;
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, shutdown]);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const stopped = new Promise<'timed_out'>((resolve) => {
      signal.addEventListener('abort', () => resolve('timed_out'), { once: true });
      timer = setTimeout(
        () => controller.abort(new RadarCollectionError('COLLECTOR_TIMED_OUT')),
        this.limits.collectorMilliseconds,
      );
    });

    const work = this.collect(collector, signal);
    try {
      const outcome = await Promise.race([stopped, work]);
      if (outcome === 'timed_out') {
        this.logger.warn(`AI Dev Radar ${job} for ${toolId} was stopped (${describeFailure(signal.reason)}).`);
        await this.waitForCleanup(work);
      }
      return { toolId, job, sourceType, outcome };
    } catch (error) {
      this.logger.warn(`AI Dev Radar ${job} for ${toolId} failed (${describeFailure(error)}).`);
      return { toolId, job, sourceType, outcome: 'failed' };
    } finally {
      clearTimeout(timer);
    }
  }

  private async collect(collector: RadarCollector, signal: AbortSignal): Promise<RadarCollectorResult['outcome']> {
    return collector.collect(signal);
  }

  private async waitForCleanup(work: Promise<unknown>): Promise<void> {
    const grace = new AbortController();
    const graceTimer = wait(this.limits.abortGraceMilliseconds, undefined, { signal: grace.signal });
    await Promise.race([Promise.allSettled([work]), graceTimer]);
    grace.abort();
    await Promise.allSettled([graceTimer]);
  }
}
