import { setTimeout as wait } from 'node:timers/promises';
import { DataSource } from 'typeorm';
import { RadarConfiguration, RadarDatabaseSettings } from '../configuration/radar-configuration';
import { describeFailure, RadarLogger } from '../radar-logger';
import { createRadarDataSource } from './radar-data-source';
import { assertRadarIsolation, RadarDatabaseRejectedError } from './radar-isolation';

export type RadarDatabaseState = 'disabled' | 'misconfigured' | 'connecting' | 'available' | 'unavailable';

export interface RadarConnectionPolicy {
  readonly connectionTimeoutMilliseconds: number;
  readonly retryDelaysMilliseconds: readonly number[];
  readonly cooldownMilliseconds: number;
}

export const DEFAULT_CONNECTION_POLICY: RadarConnectionPolicy = {
  connectionTimeoutMilliseconds: 5_000,
  retryDelaysMilliseconds: [1_000, 3_000],
  cooldownMilliseconds: 300_000,
};

export class RadarDatabase {
  private state: RadarDatabaseState;
  private dataSource: DataSource | null = null;
  private currentRound: Promise<boolean> | null = null;
  private currentCheck: Promise<boolean> | null = null;
  private cooldownTimer?: ReturnType<typeof setTimeout>;
  private readonly shutdown = new AbortController();

  constructor(
    private readonly configuration: RadarConfiguration,
    private readonly logger: RadarLogger,
    private readonly policy: RadarConnectionPolicy = DEFAULT_CONNECTION_POLICY,
  ) {
    this.state = configuration.status === 'disabled' ? 'disabled' : 'misconfigured';
    if (configuration.status === 'ready') this.state = 'unavailable';
    if (configuration.status === 'invalid') {
      this.logger.error(`AI Dev Radar is not running. ${configuration.problems.join(' ')}`);
    }
  }

  getState(): RadarDatabaseState {
    return this.state;
  }

  startInBackground(): void {
    void this.connect().then((isConnected) => {
      if (!isConnected && this.configuration.status === 'ready') this.scheduleNextRound();
    });
  }

  connect(): Promise<boolean> {
    if (this.configuration.status !== 'ready' || this.shutdown.signal.aborted) return Promise.resolve(false);
    if (this.dataSource !== null) return Promise.resolve(true);
    this.currentRound ??= this.runConnectionRound(this.configuration.database).finally(() => {
      this.currentRound = null;
    });
    return this.currentRound;
  }

  getDataSource(): DataSource | null {
    return this.dataSource;
  }

  isReachable(): Promise<boolean> {
    if (this.dataSource === null) return Promise.resolve(false);
    this.currentCheck ??= this.checkConnection(this.dataSource).finally(() => {
      this.currentCheck = null;
    });
    return this.currentCheck;
  }

  async stop(): Promise<void> {
    this.shutdown.abort();
    clearTimeout(this.cooldownTimer);
    await this.currentRound;
    const dataSource = this.dataSource;
    this.dataSource = null;
    if (this.state === 'available') this.state = 'unavailable';
    if (dataSource !== null) await this.close(dataSource);
  }

  private async checkConnection(dataSource: DataSource): Promise<boolean> {
    try {
      await dataSource.query('SELECT 1');
      return true;
    } catch (error) {
      this.logger.warn(`AI Dev Radar database check failed (${describeFailure(error)}).`);
      return false;
    }
  }

  private scheduleNextRound(): void {
    if (this.shutdown.signal.aborted) return;
    this.cooldownTimer = setTimeout(() => this.startInBackground(), this.policy.cooldownMilliseconds);
    this.cooldownTimer.unref();
  }

  private async runConnectionRound(settings: RadarDatabaseSettings): Promise<boolean> {
    this.state = 'connecting';
    const attemptCount = this.policy.retryDelaysMilliseconds.length + 1;

    for (let attempt = 1; attempt <= attemptCount; attempt++) {
      try {
        const dataSource = await this.openConnection(settings);
        if (this.shutdown.signal.aborted) {
          await this.close(dataSource);
          break;
        }
        this.dataSource = dataSource;
        this.state = 'available';
        this.logger.log(`AI Dev Radar connected with ${settings.access} access.`);
        return true;
      } catch (error) {
        this.logger.warn(`AI Dev Radar connection attempt ${attempt} of ${attemptCount} failed (${describeFailure(error)}).`);
        if (error instanceof RadarDatabaseRejectedError || attempt === attemptCount) break;
        if (!(await this.waitBeforeRetry(this.policy.retryDelaysMilliseconds[attempt - 1]))) break;
      }
    }

    this.state = 'unavailable';
    return false;
  }

  private async openConnection(settings: RadarDatabaseSettings): Promise<DataSource> {
    const dataSource = createRadarDataSource(settings, this.policy.connectionTimeoutMilliseconds, (error) => {
      this.logger.warn(`AI Dev Radar lost an idle database connection (${describeFailure(error)}).`);
    });
    await dataSource.initialize();
    try {
      await assertRadarIsolation(dataSource, settings.access);
      return dataSource;
    } catch (error) {
      await this.close(dataSource);
      throw error;
    }
  }

  private async waitBeforeRetry(delayMilliseconds: number): Promise<boolean> {
    try {
      await wait(delayMilliseconds, undefined, { signal: this.shutdown.signal });
      return true;
    } catch (error) {
      if (this.shutdown.signal.aborted) return false;
      throw error;
    }
  }

  private async close(dataSource: DataSource): Promise<void> {
    try {
      await dataSource.destroy();
    } catch (error) {
      this.logger.warn(`AI Dev Radar could not close its database connection (${describeFailure(error)}).`);
    }
  }
}
