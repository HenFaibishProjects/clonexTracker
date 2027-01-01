import { GITHUB_API_HOST } from '../http/rate-limit-gate';
import { RadarHttpClient, RadarResponse } from '../http/radar-http-client';

const GITHUB_MEDIA_TYPE = 'application/vnd.github+json';

export interface GithubRequest {
  readonly path: string;
  readonly parameters: Readonly<Record<string, string>>;
  readonly signal: AbortSignal;
  readonly etag: string | null;
  readonly isOptional: boolean;
}

export function requestGithub(http: RadarHttpClient, request: GithubRequest): Promise<RadarResponse> {
  const query = new URLSearchParams(request.parameters);
  return http.get({
    url: `https://${GITHUB_API_HOST}${request.path}?${query}`,
    allowedHosts: [GITHUB_API_HOST],
    accept: GITHUB_MEDIA_TYPE,
    signal: request.signal,
    etag: request.etag,
    isOptional: request.isOptional,
  });
}

export function formatGithubDate(date: Date): string {
  return date.toISOString().replace(/\.\d{3}Z$/, 'Z');
}
