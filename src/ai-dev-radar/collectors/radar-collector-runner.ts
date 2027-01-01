import { describeFailure, RadarLogger } from '../radar-logger';
import { RadarCollector, RadarCollectorResult } from './radar-collector';

const DEFAULT_TIMEOUT_MILLISECONDS = 120_000;

export class RadarCollectorRunner {
  constructor(
    private readonly logger: RadarLogger,
    private readonly timeoutMilliseconds: number = DEFAULT_TIMEOUT_MILLISECONDS,
  ) {}

  async runAll(collectors: readonly RadarCollector[]): Promise<RadarCollectorResult[]> {
    const results: RadarCollectorResult[] = [];
    for (const collector of collectors) {
      results.push(await this.runOne(collector));
    }
    return results;
  }

  private async runOne(collector: RadarCollector): Promise<RadarCollectorResult> {
    const { toolId, job } = collector;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<'timed_out'>((resolve) => {
      timer = setTimeout(() => {
        resolve('timed_out');
        controller.abort();
      }, this.timeoutMilliseconds);
    });

    try {
      const outcome = await Promise.race([this.collect(collector, controller.signal), deadline]);
      if (outcome === 'timed_out') this.logger.warn(`AI Dev Radar ${job} for ${toolId} timed out.`);
      return { toolId, job, outcome };
    } catch (error) {
      this.logger.warn(`AI Dev Radar ${job} for ${toolId} failed (${describeFailure(error)}).`);
      return { toolId, job, outcome: 'failed' };
    } finally {
      clearTimeout(timer);
    }
  }

  private async collect(collector: RadarCollector, signal: AbortSignal): Promise<'succeeded'> {
    await collector.collect(signal);
    return 'succeeded';
  }
}
