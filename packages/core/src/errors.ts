import type { ApiErrorCode } from '@activesource/shared';

export class CoreError extends Error {
  constructor(readonly code: ApiErrorCode, message: string, readonly details?: unknown) {
    super(message);
    this.name = 'CoreError';
  }
}
