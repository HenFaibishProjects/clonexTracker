import { RadarRequestDeferredError } from '../radar-error';
import { RadarLogger } from '../radar-logger';

const MINUTE_MILLISECONDS = 60_000;
const MAXIMUM_BACKOFF_MILLISECONDS = 60 * MINUTE_MILLISECONDS;
const MAXIMUM_WAIT_MILLISECONDS = 24 * 60 * MINUTE_MILLISECONDS;
const LOW_ALLOWANCE_RATIO = 0.2;

export const GITHUB_API_HOST = 'api.github.com';
export const GITHUB_SEARCH_SCOPE = `${GITHUB_API_HOST}/search`;
const GITHUB_SCOPES = [GITHUB_API_HOST, GITHUB_SEARCH_SCOPE];

export type ResponseHeaders = Readonly<Record<string, unknown>>;

export interface RateLimitWait {
  readonly scope: string;
  readonly retryAt: Date | null;
  readonly consecutiveLimits: number;
}

export interface RateLimitStore {
  readWaits(): Promise<RateLimitWait[]>;
  saveWait(wait: RateLimitWait): Promise<void>;
}

interface Allowance {
  readonly remaining: number;
  readonly limit: number;
  readonly resetAt: Date;
}

export function readRetryAfter(value: unknown, now: number): Date | null {
  if (typeof value !== 'string') return null;
  const text = value.trim();
  const time = /^\d+$/.test(text) ? now + Number(text) * 1_000 : Date.parse(text);
  if (!Number.isFinite(time) || time <= now) return null;
  return new Date(Math.min(time, now + MAXIMUM_WAIT_MILLISECONDS));
}

export function findRateLimitScope(url: URL): string {
  return url.hostname === GITHUB_API_HOST && url.pathname.startsWith('/search/') ? GITHUB_SEARCH_SCOPE : url.hostname;
}

export class RateLimitGate {
  private readonly waits = new Map<string, RateLimitWait>();
  private readonly allowances = new Map<string, Allowance>();
  private readonly reportedScopes = new Set<string>();

  constructor(
    private readonly store: RateLimitStore,
    private readonly logger: RadarLogger,
    private readonly now: () => number = Date.now,
  ) {}

  async load(): Promise<void> {
    for (const wait of await this.store.readWaits()) this.waits.set(wait.scope, wait);
  }

  assertOpen(scope: string, isOptional: boolean): void {
    const retryAt = this.waits.get(scope)?.retryAt;
    if (retryAt && retryAt.getTime() > this.now()) throw new RadarRequestDeferredError(scope, retryAt);

    const allowance = this.allowances.get(scope);
    if (isOptional && allowance && this.isLow(allowance)) {
      throw new RadarRequestDeferredError(scope, allowance.resetAt);
    }
  }

  async recordSuccess(scope: string, headers: ResponseHeaders): Promise<void> {
    const allowance = this.readAllowance(headers);
    if (allowance) {
      this.allowances.set(scope, allowance);
      this.reportLowAllowance(scope, allowance);
    }

    const isExhausted = allowance?.remaining === 0 && allowance.resetAt.getTime() > this.now();
    const hadLimits = (this.waits.get(scope)?.consecutiveLimits ?? 0) > 0;
    if (isExhausted || hadLimits) {
      await this.save({ scope, retryAt: isExhausted ? allowance.resetAt : null, consecutiveLimits: 0 });
    }
  }

  async recordLimit(scope: string, headers: ResponseHeaders): Promise<Date> {
    const now = this.now();
    const allowance = this.readAllowance(headers);
    const isExhausted = allowance?.remaining === 0 && allowance.resetAt.getTime() > now;
    const consecutiveLimits = (this.waits.get(scope)?.consecutiveLimits ?? 0) + 1;
    const backoff = Math.min(MINUTE_MILLISECONDS * 2 ** (consecutiveLimits - 1), MAXIMUM_BACKOFF_MILLISECONDS);
    const retryAt = readRetryAfter(headers['retry-after'], now)
      ?? (isExhausted ? allowance.resetAt : new Date(now + backoff));

    const affectsAllGithubRequests = GITHUB_SCOPES.includes(scope) && !isExhausted;
    for (const affectedScope of affectsAllGithubRequests ? GITHUB_SCOPES : [scope]) {
      await this.save({ scope: affectedScope, retryAt, consecutiveLimits });
    }
    this.logger.warn(`AI Dev Radar is rate limited by ${scope} until ${retryAt.toISOString()}.`);
    return retryAt;
  }

  private async save(wait: RateLimitWait): Promise<void> {
    this.waits.set(wait.scope, wait);
    await this.store.saveWait(wait);
  }

  private readAllowance(headers: ResponseHeaders): Allowance | null {
    const remaining = Number(headers['x-ratelimit-remaining'] ?? NaN);
    const limit = Number(headers['x-ratelimit-limit'] ?? NaN);
    const reset = Number(headers['x-ratelimit-reset'] ?? NaN);
    if (![remaining, limit, reset].every(Number.isSafeInteger) || limit <= 0) return null;
    const latestReset = this.now() + MAXIMUM_WAIT_MILLISECONDS;
    return { remaining, limit, resetAt: new Date(Math.min(reset * 1_000, latestReset)) };
  }

  private isLow(allowance: Allowance): boolean {
    return allowance.remaining < allowance.limit * LOW_ALLOWANCE_RATIO && allowance.resetAt.getTime() > this.now();
  }

  private reportLowAllowance(scope: string, allowance: Allowance): void {
    if (!this.isLow(allowance) || this.reportedScopes.has(scope)) return;
    this.reportedScopes.add(scope);
    this.logger.warn(`AI Dev Radar has ${allowance.remaining} of ${allowance.limit} requests left for ${scope}.`);
  }
}
