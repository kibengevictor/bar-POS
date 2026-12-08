import {
  DEFAULT_ERROR_MESSAGE,
  ERROR_HTTP_STATUS,
  type ApiErrorBody,
  type ErrorCode,
} from '@barpos/shared';

export interface AppErrorOptions {
  message?: string;
  details?: unknown;
  cause?: unknown;
}

export class AppError extends Error {
  readonly code: ErrorCode;
  readonly statusCode: number;
  readonly details: unknown;

  constructor(code: ErrorCode, options: AppErrorOptions = {}) {
    const message = options.message ?? DEFAULT_ERROR_MESSAGE[code];
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = 'AppError';
    this.code = code;
    this.statusCode = ERROR_HTTP_STATUS[code];
    this.details = options.details;
  }

  toBody(requestId: string): ApiErrorBody {
    const body: ApiErrorBody = {
      error: {
        code: this.code,
        message: this.code === 'INTERNAL' ? DEFAULT_ERROR_MESSAGE.INTERNAL : this.message,
        request_id: requestId,
      },
    };
    if (this.details !== undefined) {
      body.error.details = this.details;
    }
    return body;
  }
}
