import { Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, Matches, Max, Min } from 'class-validator';

const MAXIMUM_LIMIT = 100;
const DEFAULT_LIMIT = 30;
const CURSOR_PATTERN = /^[A-Za-z0-9_-]{1,300}$/;
const VERSION_PATTERN = /^\d{1,10}\.\d{1,10}\.\d{1,10}(?:-[0-9A-Za-z.]{1,45})?$/;

export class RadarPageRequest {
  @IsOptional()
  @Matches(CURSOR_PATTERN)
  readonly cursor?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(MAXIMUM_LIMIT)
  readonly limit: number = DEFAULT_LIMIT;
}

export class RadarReleasesRequest extends RadarPageRequest {
  @IsOptional()
  @IsIn(['true', 'false'])
  readonly includePrerelease?: string;
}

export class RadarTimelineRequest extends RadarReleasesRequest {
  @IsOptional()
  @Matches(/^[a-z0-9-]{1,40}$/)
  readonly tool?: string;

  @IsOptional()
  @IsIn(['release', 'service_status'])
  readonly type?: 'release' | 'service_status';
}

export class RadarIssuesRequest extends RadarPageRequest {
  @IsOptional()
  @IsIn(['bug', 'regression'])
  readonly kind?: string;

  @IsOptional()
  @IsIn(['reported', 'reproduced', 'acknowledged', 'fixed'])
  readonly evidenceLevel?: string;

  @IsOptional()
  @Matches(VERSION_PATTERN)
  readonly version?: string;

  @IsOptional()
  @IsIn(['open', 'closed'])
  readonly state?: string;
}

export class RadarComparisonRequest {
  @Matches(VERSION_PATTERN)
  readonly from!: string;

  @Matches(VERSION_PATTERN)
  readonly to!: string;
}
