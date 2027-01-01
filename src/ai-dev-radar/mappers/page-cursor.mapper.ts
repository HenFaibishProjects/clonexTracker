import { RadarApiException } from '../exceptions/radar-api.exception';

const ISO_DATE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const MAXIMUM_IDENTIFIER = BigInt('9223372036854775807');

export interface PagePosition {
  readonly occurredAt: string;
  readonly identifier: string;
}

export class PageCursorMapper {
  convert(position: PagePosition): string {
    return Buffer.from(JSON.stringify([position.occurredAt, position.identifier])).toString('base64url');
  }

  parse(cursor: string | undefined, kind: 'numeric' | 'timeline'): PagePosition | null {
    if (cursor === undefined) return null;
    const values = this.decode(cursor);
    const [occurredAt, identifier] = Array.isArray(values) ? values : [];
    const isDate = typeof occurredAt === 'string' && ISO_DATE.test(occurredAt) && Number.isFinite(Date.parse(occurredAt));
    if (!isDate || typeof identifier !== 'string' || !this.isIdentifier(identifier, kind)) {
      throw new RadarApiException('INVALID_REQUEST', 'The cursor is invalid.');
    }
    return { occurredAt, identifier };
  }

  private decode(cursor: string): unknown {
    try {
      return JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
    } catch (error) {
      throw new RadarApiException('INVALID_REQUEST', 'The cursor is invalid.', error);
    }
  }

  private isIdentifier(identifier: string, kind: 'numeric' | 'timeline'): boolean {
    if (kind === 'timeline') return /^(?:release|service_status):[a-z0-9-]{1,40}$/.test(identifier);
    return /^\d{1,19}$/.test(identifier) && BigInt(identifier) <= MAXIMUM_IDENTIFIER;
  }
}
