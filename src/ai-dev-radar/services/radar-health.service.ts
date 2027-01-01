import { Injectable } from '@nestjs/common';
import { RadarDatabase } from '../database/radar-database';
import { RadarHealthResponse } from '../dto/radar-health.response';

@Injectable()
export class RadarHealthService {
  constructor(private readonly database: RadarDatabase) {}

  async getHealth(): Promise<RadarHealthResponse> {
    const state = this.database.getState();
    const isUnreachable = state === 'available' && !(await this.database.isReachable());
    return { status: isUnreachable ? 'unavailable' : state, checkedAt: new Date().toISOString() };
  }
}
