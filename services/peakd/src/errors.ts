import { errorMessages, type ErrorCode } from '@peak-os/contracts';

export class ApiError extends Error {
  readonly code: ErrorCode;
  readonly statusCode: number;

  constructor(code: ErrorCode, statusCode: number) {
    super(errorMessages[code]);
    this.code = code;
    this.statusCode = statusCode;
  }
}
