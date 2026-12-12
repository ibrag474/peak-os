import { errorMessages, type ErrorCode } from '@peak-os/contracts';

export class ApiError extends Error {
  constructor(public readonly code: ErrorCode, public readonly status: number) {
    super(errorMessages[code]);
  }
}
