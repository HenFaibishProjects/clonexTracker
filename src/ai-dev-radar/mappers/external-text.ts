import { RadarCollectionError } from '../radar-error';

const UNSTORABLE_CHARACTERS = /[\u0000\uD800-\uDFFF]/gu;

export function cleanText(value: string, maximumLength: number): string {
  return value.slice(0, maximumLength).replace(UNSTORABLE_CHARACTERS, '').trim();
}

export function readDate(value: string): string | null {
  const time = Date.parse(value);
  return Number.isFinite(time) ? new Date(time).toISOString() : null;
}

export function isLinkTo(value: string, hosts: readonly string[]): boolean {
  if (!URL.canParse(value)) return false;
  const url = new URL(value);
  return url.protocol === 'https:' && hosts.includes(url.host) && !url.username && !url.password;
}

export function parseJson(body: string): unknown {
  try {
    return JSON.parse(body);
  } catch (error) {
    throw new RadarCollectionError('RESPONSE_INVALID', null, { cause: error });
  }
}
