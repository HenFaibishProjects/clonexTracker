import { HttpService } from '@nestjs/axios';
import { isAxiosError } from 'axios';
import { firstValueFrom, timeout, TimeoutError } from 'rxjs';
import { setTimeout as sleep } from 'node:timers/promises';

import { InvalidStatusFeed, isConfirmed, Provider, Reading } from './ai-status.providers';

const REQUEST_TIMEOUT_MS = 7_000;
const DEFAULT_MAX_BYTES = 2 * 1024 * 1024;
const RETRY_AFTER_MAX_MS = 8.64e15;

export interface ProviderCheck extends Reading {
  provider: string;
  checkedAt: Date;
  responseTimeMs: number | null;
  retryAfter: Date | null;
}

export function retryAfterAt(value: unknown, now: number): number | null {
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  const text = String(value).trim();
  const time = /^\d+$/.test(text) ? now + Number(text) * 1000 : Date.parse(text);
  return Number.isFinite(time) && time > now && time <= RETRY_AFTER_MAX_MS ? time : null;
}

export async function checkProvider(
  http: HttpService,
  provider: Provider,
  backoff: (ms: number) => Promise<unknown> = sleep,
): Promise<ProviderCheck | null> {
  if ('unsupportedReason' in provider) return null;

  const result = (reading: Reading, responseTimeMs: number | null = null, retryAfter: Date | null = null): ProviderCheck => ({
    ...reading, description: reading.description.slice(0, 300), provider: provider.id,
    checkedAt: new Date(), responseTimeMs, retryAfter,
  });

  for (let attempt = 0; ; attempt++) {
    const started = performance.now();
    try {
      const response = await firstValueFrom(http.get<unknown>(provider.url, {
        timeout: REQUEST_TIMEOUT_MS,
        maxContentLength: provider.maxBytes ?? DEFAULT_MAX_BYTES,
        maxRedirects: 2,
        headers: { Accept: 'application/json, application/rss+xml, application/xml, text/xml' },
      }).pipe(timeout(REQUEST_TIMEOUT_MS + 250)));
      const elapsed = Math.round(performance.now() - started);
      const reading = provider.parse(response.data);
      return result(reading, isConfirmed(reading.status) ? elapsed : null);
    } catch (error) {
      if (error instanceof InvalidStatusFeed) {
        return result({ status: 'unknown', description: error.message });
      }
      if (!isAxiosError(error) && !(error instanceof TimeoutError)) {
        return result({ status: 'unknown', description: 'Unexpected error while reading the status feed.' });
      }

      const response = isAxiosError(error) ? error.response : undefined;
      const code = response?.status;
      const now = Date.now();
      const retryAt = retryAfterAt(response?.headers['retry-after'], now);
      if (code === 429 || retryAt !== null) {
        return result({
          status: 'unreachable',
          description: code === 429 ? 'Status endpoint rate limited the monitor.' : `Status endpoint returned HTTP ${code}.`,
        }, null, new Date(retryAt ?? now + 60_000));
      }

      const timedOut = error instanceof TimeoutError
        || (isAxiosError(error) && ['ECONNABORTED', 'ETIMEDOUT'].includes(error.code ?? ''));
      const network = !response && (!isAxiosError(error) || error.code !== 'ERR_BAD_RESPONSE');
      if (attempt === 0 && (timedOut || network || [408, 500, 502, 503, 504].includes(code ?? 0))) {
        await backoff(500 + Math.floor(Math.random() * 250));
        continue;
      }

      if (!network && !code) {
        return result({ status: 'unknown', description: 'The status endpoint response exceeded the allowed size or was invalid.' });
      }
      return result({
        status: 'unreachable',
        description: code ? `Status endpoint returned HTTP ${code}.`
          : timedOut ? 'Status endpoint request timed out.' : 'Status endpoint could not be reached.',
      });
    }
  }
}
