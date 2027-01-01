import { RadarChannelChange } from './radar-channel-change.entity';
import { RadarDailySignal } from './radar-daily-signal.entity';
import { RadarIssue } from './radar-issue.entity';
import { RadarRelease } from './radar-release.entity';
import { RadarServiceStatusChange } from './radar-service-status-change.entity';
import { RadarSourceState } from './radar-source-state.entity';

export const RADAR_ENTITIES = [
  RadarRelease,
  RadarChannelChange,
  RadarIssue,
  RadarServiceStatusChange,
  RadarDailySignal,
  RadarSourceState,
];
