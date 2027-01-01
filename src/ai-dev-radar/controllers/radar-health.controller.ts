import { Controller, Get, Header } from '@nestjs/common';
import { RadarHealthResponse } from '../dto/radar-health.response';
import { RadarHealthService } from '../services/radar-health.service';

@Controller('ai-dev-radar')
export class RadarHealthController {
  constructor(private readonly healthService: RadarHealthService) {}

  @Get('health')
  @Header('Cache-Control', 'no-store')
  getHealth(): Promise<RadarHealthResponse> {
    return this.healthService.getHealth();
  }
}
