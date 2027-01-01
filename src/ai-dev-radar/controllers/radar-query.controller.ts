import { Controller, Get, Header, Param, Query, UseFilters, UsePipes, ValidationPipe } from '@nestjs/common';
import {
  RadarComparisonRequest, RadarIssuesRequest, RadarReleasesRequest, RadarTimelineRequest,
} from '../dto/radar-query.request';
import {
  RadarComparisonResponse, RadarIssuesResponse, RadarOverviewResponse, RadarPageResponse, RadarReleaseResponse,
  RadarTimelineEntryResponse,
} from '../dto/radar.response';
import { RadarApiException } from '../exceptions/radar-api.exception';
import { RadarExceptionFilter } from '../exceptions/radar-exception.filter';
import { RadarQueryService } from '../services/radar-query.service';

const PUBLIC_CACHE = 'public, max-age=60';

@Controller('ai-dev-radar')
@UseFilters(RadarExceptionFilter)
@UsePipes(new ValidationPipe({
  transform: true,
  whitelist: true,
  forbidNonWhitelisted: true,
  exceptionFactory: (errors): RadarApiException => {
    const parameters = errors.map(({ property }) => property).join(', ');
    return new RadarApiException('INVALID_REQUEST', `Invalid parameters: ${parameters}.`);
  },
}))
export class RadarQueryController {
  constructor(private readonly queryService: RadarQueryService) {}

  @Get('overview')
  @Header('Cache-Control', PUBLIC_CACHE)
  getOverview(): Promise<RadarOverviewResponse> {
    return this.queryService.getOverview();
  }

  @Get('timeline')
  @Header('Cache-Control', PUBLIC_CACHE)
  getTimeline(@Query() request: RadarTimelineRequest): Promise<RadarPageResponse<RadarTimelineEntryResponse>> {
    return this.queryService.getTimeline(request);
  }

  @Get('tools/:toolId/releases')
  @Header('Cache-Control', PUBLIC_CACHE)
  getReleases(
    @Param('toolId') toolId: string,
    @Query() request: RadarReleasesRequest,
  ): Promise<RadarPageResponse<RadarReleaseResponse>> {
    return this.queryService.getReleases(toolId, request);
  }

  @Get('tools/:toolId/issues')
  @Header('Cache-Control', PUBLIC_CACHE)
  getIssues(@Param('toolId') toolId: string, @Query() request: RadarIssuesRequest): Promise<RadarIssuesResponse> {
    return this.queryService.getIssues(toolId, request);
  }

  @Get('tools/:toolId/compare')
  @Header('Cache-Control', PUBLIC_CACHE)
  compare(
    @Param('toolId') toolId: string,
    @Query() request: RadarComparisonRequest,
  ): Promise<RadarComparisonResponse> {
    return this.queryService.compare(toolId, request);
  }
}
