import { RadarCoverage } from '../configuration/provider-registry';

export interface RadarPageResponse<Item> {
  readonly items: readonly Item[];
  readonly nextCursor: string | null;
}

export interface RadarSignalResponse {
  readonly code: string;
  readonly bugReports: number | null;
  readonly regressionReports: number | null;
  readonly evaluatedOn: string | null;
}

export interface RadarReleaseResponse {
  readonly version: string | null;
  readonly title: string;
  readonly isPrerelease: boolean;
  readonly publishedAt: string;
  readonly sourceUrl: string;
  readonly signal: RadarSignalResponse | null;
}

export interface RadarSourceResponse {
  readonly type: string;
  readonly lastSuccessAt: string | null;
  readonly isStale: boolean;
  readonly reason: 'never_collected' | 'failing' | null;
}

export interface RadarServiceStatusResponse {
  readonly status: string;
  readonly description: string;
  readonly checkedAt: string | null;
  readonly sourceUrl: string;
}

export interface RadarToolResponse {
  readonly id: string;
  readonly name: string;
  readonly notice: string | null;
  readonly coverage: RadarCoverage;
  readonly latestRelease: Omit<RadarReleaseResponse, 'signal'> | null;
  readonly channels: Readonly<Record<string, string>>;
  readonly signal: RadarSignalResponse;
  readonly serviceStatus: RadarServiceStatusResponse | null;
  readonly sources: readonly RadarSourceResponse[];
}

export interface RadarOverviewResponse {
  readonly tools: readonly RadarToolResponse[];
}

export interface RadarIssueResponse {
  readonly number: number;
  readonly title: string;
  readonly sourceUrl: string;
  readonly state: string;
  readonly kind: string;
  readonly classificationRule: string;
  readonly evidenceLevel: string;
  readonly evidenceRule: string;
  readonly isDuplicate: boolean;
  readonly affectedVersion: string | null;
  readonly lastWorkingVersion: string | null;
  readonly fixedInVersion: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly closedAt: string | null;
}

export interface RadarIssuesResponse extends RadarPageResponse<RadarIssueResponse> {
  readonly coverage: RadarCoverage['issues'];
}

export interface RadarTimelineEntryResponse {
  readonly type: 'release' | 'service_status';
  readonly toolId: string;
  readonly occurredAt: string;
  readonly endedAt: string | null;
  readonly version: string | null;
  readonly isPrerelease: boolean | null;
  readonly status: string | null;
  readonly title: string;
  readonly sourceUrl: string | null;
}

export interface RadarComparisonResponse {
  readonly from: RadarReleaseResponse;
  readonly to: RadarReleaseResponse;
  readonly newerStableReleases: readonly RadarReleaseResponse[];
  readonly referencedFixes: readonly RadarIssueResponse[] | null;
}
