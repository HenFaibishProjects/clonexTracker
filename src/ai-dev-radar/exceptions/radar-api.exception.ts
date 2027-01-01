import { HttpException, HttpStatus } from '@nestjs/common';

const STATUS_BY_CODE = {
  INVALID_REQUEST: HttpStatus.BAD_REQUEST,
  TOOL_NOT_FOUND: HttpStatus.NOT_FOUND,
  VERSION_NOT_FOUND: HttpStatus.NOT_FOUND,
  COMPARISON_NOT_SUPPORTED: HttpStatus.UNPROCESSABLE_ENTITY,
  RADAR_UNAVAILABLE: HttpStatus.SERVICE_UNAVAILABLE,
} as const;

export type RadarApiErrorCode = keyof typeof STATUS_BY_CODE;

export class RadarApiException extends HttpException {
  constructor(code: RadarApiErrorCode, message: string, cause?: unknown) {
    const statusCode = STATUS_BY_CODE[code];
    super({ statusCode, code, message }, statusCode, { cause });
  }
}
