import { RadarTool, ServiceStatusSource } from '../configuration/provider-registry';
import {
  RadarIssueResponse, RadarReleaseResponse, RadarServiceStatusResponse, RadarSignalResponse, RadarTimelineEntryResponse,
} from '../dto/radar.response';
import { IssueRow, OpenStatusRow, ReleaseRow, TimelineRow } from '../repositories/radar-read.repository';

export class ReleaseResponseMapper {
  convert(release: ReleaseRow): RadarReleaseResponse {
    const { version, title, isPrerelease, sourceUrl } = release;
    return {
      version, title, isPrerelease, publishedAt: release.publishedAt.toISOString(), sourceUrl, signal: this.convertSignal(release),
    };
  }

  convertSignal(release: ReleaseRow): RadarSignalResponse | null {
    if (release.signal === null) return null;
    const { signal: code, bugReports, regressionReports, evaluatedOn } = release;
    return { code, bugReports, regressionReports, evaluatedOn };
  }
}

export class IssueResponseMapper {
  convert({ id, ...issue }: IssueRow): RadarIssueResponse {
    return {
      ...issue,
      createdAt: issue.createdAt.toISOString(),
      updatedAt: issue.updatedAt.toISOString(),
      closedAt: issue.closedAt?.toISOString() ?? null,
    };
  }
}

export class TimelineEntryResponseMapper {
  convert({ identifier, ...entry }: TimelineRow, tool: RadarTool): RadarTimelineEntryResponse {
    return {
      ...entry,
      occurredAt: entry.occurredAt.toISOString(),
      endedAt: entry.endedAt?.toISOString() ?? null,
      sourceUrl: entry.sourceUrl ?? findStatusPage(tool),
    };
  }
}

export class ServiceStatusResponseMapper {
  convert(status: OpenStatusRow, source: ServiceStatusSource, checkedAt: Date | null): RadarServiceStatusResponse {
    return {
      status: status.status,
      description: status.description,
      checkedAt: checkedAt?.toISOString() ?? null,
      sourceUrl: new URL(source.url).origin,
    };
  }
}

function findStatusPage(tool: RadarTool): string | null {
  const source = tool.sources.find((candidate) => candidate.type === 'service_status');
  return source ? new URL(source.url).origin : null;
}
