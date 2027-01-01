import { Logger, Module, OnApplicationBootstrap, OnApplicationShutdown } from '@nestjs/common';
import { RadarConfiguration, readRadarConfiguration } from './configuration/radar-configuration';
import { RADAR_CONFIGURATION } from './configuration/radar-configuration-token';
import { RadarHealthController } from './controllers/radar-health.controller';
import { RadarQueryController } from './controllers/radar-query.controller';
import { RadarDatabase } from './database/radar-database';
import { RadarHealthService } from './services/radar-health.service';
import { RadarQueryService } from './services/radar-query.service';

@Module({
  controllers: [RadarHealthController, RadarQueryController],
  providers: [
    RadarHealthService,
    RadarQueryService,
    {
      provide: RADAR_CONFIGURATION,
      useFactory: (): RadarConfiguration => readRadarConfiguration(process.env, 'reader'),
    },
    {
      provide: RadarDatabase,
      inject: [RADAR_CONFIGURATION],
      useFactory: (configuration: RadarConfiguration): RadarDatabase =>
        new RadarDatabase(configuration, new Logger('AiDevRadar')),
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
