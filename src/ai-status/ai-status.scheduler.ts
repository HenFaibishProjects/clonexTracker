import { Injectable, Logger, OnApplicationBootstrap, OnApplicationShutdown } from '@nestjs/common';
import { AiStatusService } from './ai-status.service';
import { monitoringSlot } from './ai-status.settings';

@Injectable()
export class AiStatusScheduler implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(AiStatusScheduler.name);
  private timer?: ReturnType<typeof setTimeout>;

  constructor(private readonly aiStatusService: AiStatusService) {}

  onApplicationBootstrap(): void {
    this.tick();
  }

  onApplicationShutdown(): void {
    clearTimeout(this.timer);
  }

  private tick(): void {
    const interval = this.aiStatusService.intervalMs;
    const slot = monitoringSlot(Date.now(), interval);
    this.timer = setTimeout(() => this.tick(), Math.max(1, slot + interval - Date.now()));
    this.timer.unref();
    void this.aiStatusService.checkAndStoreAll(slot).catch((error: unknown) => {
      this.logger.error(`AI status check could not be stored: ${error instanceof Error ? error.message : 'Unknown error'}`);
    });
  }
}
