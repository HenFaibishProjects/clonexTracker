import { RadarDatabaseState } from '../database/radar-database';

export class RadarHealthResponse {
  readonly status!: RadarDatabaseState;
  readonly checkedAt!: string;
}
