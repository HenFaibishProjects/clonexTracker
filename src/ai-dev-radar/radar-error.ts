export class RadarCollectionError extends Error {
  constructor(
    readonly code: string,
    readonly retryAt: Date | null = null,
    options?: { readonly cause?: unknown },
  ) {
    super(`AI Dev Radar collection stopped: ${code}.`);
    if (options?.cause !== undefined) Object.defineProperty(this, 'cause', { value: options.cause });
  }
}

export class RadarRequestDeferredError extends RadarCollectionError {
  constructor(readonly scope: string, retryAt: Date) {
    super('RATE_LIMIT_WAIT', retryAt);
  }
}
