import axios, { AxiosInstance, AxiosResponse, isAxiosError } from 'axios';
import { setTimeout as wait } from 'node:timers/promises';
import { RadarCollectionError, RadarRequestDeferredError } from '../radar-error';
import { findRateLimitScope, GITHUB_API_HOST, RateLimitGate, readRetryAfter } from './rate-limit-gate';

const USER_AGENT = 'radar-collector/1.0';
const GITHUB_API_VERSION = '2022-11-28';
const NOT_MODIFIED = 304;
const FORBIDDEN = 403;
const TOO_MANY_REQUESTS = 429;
const RETRYABLE_STATUSES = [408, 500, 502, 503, 504];

export interface HttpPolicy {
  readonly protocol: 'https:' | 'http:';
  readonly timeoutMilliseconds: number;
  readonly maximumBytes: number;
  readonly maximumRedirects: number;
  readonly retryDelaysMilliseconds: readonly number[];
}

export const DEFAULT_HTTP_POLICY: HttpPolicy = {
  protocol: 'https:',
  timeoutMilliseconds: 30_000,
  maximumBytes: 16 * 1024 * 1024,
  maximumRedirects: 2,
  retryDelaysMilliseconds: [1_000, 3_000],
};

export interface RadarRequest {
  readonly url: string;
  readonly allowedHosts: readonly string[];
  readonly accept: string;
  readonly signal: AbortSignal;
  readonly etag?: string | null;
  readonly isOptional?: boolean;
}

export type RadarResponse =
  | { readonly status: 'not_modified' }
  | { readonly status: 'ok'; readonly body: string; readonly etag: string | null };

export class RadarHttpClient {
  private readonly http: AxiosInstance = axios.create({
    responseType: 'text',
    transformResponse: [(body: unknown): unknown => body],
    validateStatus: () => true,
  });

  constructor(
    private readonly gate: RateLimitGate,
    private readonly githubToken: string | null,
    private readonly policy: HttpPolicy = DEFAULT_HTTP_POLICY,
  ) {}

  async get(request: RadarRequest): Promise<RadarResponse> {
    const url = new URL(request.url);
    if (!this.isAllowed(url, request.allowedHosts)) throw new RadarCollectionError('HOST_REFUSED');
    const scope = findRateLimitScope(url);

    for (let attempt = 0; ; attempt++) {
      request.signal.throwIfAborted();
      this.gate.assertOpen(scope, request.isOptional ?? false);
      try {
        return await this.send(url, scope, request);
      } catch (error) {
        request.signal.throwIfAborted();
        const hasAttemptsLeft = attempt < this.policy.retryDelaysMilliseconds.length;
        if (!hasAttemptsLeft || !this.isRetryable(error)) throw error;
        await this.waitBeforeRetry(this.policy.retryDelaysMilliseconds[attempt], request.signal);
      }
    }
  }

  private async send(url: URL, scope: string, request: RadarRequest): Promise<RadarResponse> {
    const response = await this.execute(url, request);
    if (this.isRateLimited(response)) {
      throw new RadarRequestDeferredError(scope, await this.gate.recordLimit(scope, response.headers));
    }
    if (response.status === NOT_MODIFIED && request.etag) {
      await this.gate.recordSuccess(scope, response.headers);
      return { status: 'not_modified' };
    }
    if (response.status < 200 || response.status >= 300) {
      const retryAt = readRetryAfter(response.headers['retry-after'], Date.now());
      throw new RadarCollectionError(`HTTP_${response.status}`, retryAt);
    }
    await this.gate.recordSuccess(scope, response.headers);
    const etag: unknown = response.headers.etag;
    return { status: 'ok', body: response.data, etag: typeof etag === 'string' ? etag : null };
  }

  private async execute(url: URL, request: RadarRequest): Promise<AxiosResponse<string>> {
    const deadline = AbortSignal.timeout(this.policy.timeoutMilliseconds);
    let isRedirectRefused = false;
    try {
      return await this.http.get<string>(url.href, {
        headers: this.createHeaders(url, request),
        signal: AbortSignal.any([request.signal, deadline]),
        maxContentLength: this.policy.maximumBytes,
        maxRedirects: this.policy.maximumRedirects,
        beforeRedirect: (options: Record<string, unknown>): void => {
          isRedirectRefused = !this.isAllowed(new URL(String(options.href)), request.allowedHosts);
          if (isRedirectRefused) throw new RadarCollectionError('REDIRECT_REFUSED');
        },
      });
    } catch (error) {
      request.signal.throwIfAborted();
      if (isRedirectRefused) throw new RadarCollectionError('REDIRECT_REFUSED');
      if (deadline.aborted) throw new RadarCollectionError('REQUEST_TIMED_OUT', null, { cause: error });
      throw this.translate(error);
    }
  }

  private translate(error: unknown): RadarCollectionError {
    if (!isAxiosError(error)) return new RadarCollectionError('REQUEST_FAILED', null, { cause: error });
    if (error.code === 'ERR_FR_TOO_MANY_REDIRECTS') return new RadarCollectionError('TOO_MANY_REDIRECTS');
    if (error.message.includes('maxContentLength')) return new RadarCollectionError('RESPONSE_TOO_LARGE');
    return new RadarCollectionError('NETWORK_ERROR', null, { cause: error });
  }

  private createHeaders(url: URL, request: RadarRequest): Record<string, string> {
    const headers: Record<string, string> = { Accept: request.accept, 'User-Agent': USER_AGENT };
    if (request.etag) headers['If-None-Match'] = request.etag;
    if (url.hostname === GITHUB_API_HOST) {
      headers['X-GitHub-Api-Version'] = GITHUB_API_VERSION;
      if (this.githubToken !== null) headers.Authorization = `Bearer ${this.githubToken}`;
    }
    return headers;
  }

  private isAllowed(url: URL, allowedHosts: readonly string[]): boolean {
    return url.protocol === this.policy.protocol && allowedHosts.includes(url.host) && !url.username && !url.password;
  }

  private isRateLimited(response: AxiosResponse<string>): boolean {
    if (response.status === TOO_MANY_REQUESTS) return true;
    if (response.status !== FORBIDDEN) return false;
    return response.headers['retry-after'] !== undefined
      || response.headers['x-ratelimit-remaining'] === '0'
      || /rate limit/i.test(response.data);
  }

  private isRetryable(error: unknown): boolean {
    if (!(error instanceof RadarCollectionError) || error.retryAt !== null) return false;
    const retryableCodes = ['NETWORK_ERROR', 'REQUEST_TIMED_OUT', ...RETRYABLE_STATUSES.map((status) => `HTTP_${status}`)];
    return retryableCodes.includes(error.code);
  }

  private async waitBeforeRetry(delayMilliseconds: number, signal: AbortSignal): Promise<void> {
    const jitter = Math.random() * delayMilliseconds * 0.25;
    try {
      await wait(delayMilliseconds + jitter, undefined, { signal });
    } catch (error) {
      signal.throwIfAborted();
      throw error;
    }
  }
}
