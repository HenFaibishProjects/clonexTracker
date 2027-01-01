import { Logger, Module, OnApplicationBootstrap, OnApplicationShutdown } from '@nestjs/common';
import { readRadarConfiguration } from './configuration/radar-configuration';
import { RadarHealthController } from './controllers/radar-health.controller';
import { RadarDatabase } from './database/radar-database';
import { RadarHealthService } from './services/radar-health.service';

@Module({
  controllers: [RadarHealthController],
  providers: [
    RadarHealthService,
    {
      provide: RadarDatabase,
      useFactory: (): RadarDatabase =>
        new RadarDatabase(readRadarConfiguration(process.env, 'reader'), new Logger('AiDevRadar')),
    },
  ],
})
export class AiDevRadarModule implements OnApplicationBootstrap, OnApplicationShutdown {
  constructor(private readonly database: RadarDatabase) {}

  onApplicationBootstrap(): void {
    this.database.startInBackground();
  }

  async onApplicationShutdown(): Promise<void> {
    await this.database.stop();
  }
}
