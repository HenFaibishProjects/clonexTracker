const SAFE_ERROR_CODE = /^[A-Z0-9_]{3,60}$/;

export interface RadarLogger {
  log(message: string): void;
  warn(message: string): void;
  error(message: string): void;
}

export function describeFailure(error: unknown): string {
  const code = error instanceof Error ? (error as NodeJS.ErrnoException).code : undefined;
  return typeof code === 'string' && SAFE_ERROR_CODE.test(code) ? code : 'UNSPECIFIED_ERROR';
}
