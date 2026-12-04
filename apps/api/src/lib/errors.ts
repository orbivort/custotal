// ApiError and factories producing the FR-CC-10 JSON error envelope:
// { "error": { "code", "message", "details"?: [{ "field", "message" }], "current"?: record } }.
//
// `details` carries per-field validation messages only. `current` is reserved for
// FR-CC-13: the version of the record currently stored, returned on a stale-write
// 409 so the client can offer a re-apply instead of losing the user's edits.
import type { ConflictRecord } from '@custotal/contracts/domain';

export interface FieldError {
  field: string;
  message: string;
}

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details?: FieldError[];
  readonly current?: ConflictRecord;

  constructor(
    status: number,
    code: string,
    message: string,
    details?: FieldError[],
    current?: ConflictRecord,
  ) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.details = details;
    this.current = current;
  }
}

export const errors = {
  validation(details: FieldError[], message = 'Please correct the highlighted fields.'): ApiError {
    return new ApiError(400, 'validation', message, details);
  },
  badRequest(code = 'bad_request', message: string): ApiError {
    return new ApiError(400, code, message);
  },
  unauthorized(message = 'Authentication required.'): ApiError {
    return new ApiError(401, 'unauthorized', message);
  },
  invalidCredentials(): ApiError {
    return new ApiError(401, 'invalid_credentials', 'Invalid email or password.');
  },
  forbidden(message = 'You do not have permission to perform this action.'): ApiError {
    return new ApiError(403, 'forbidden', message);
  },
  adminOnly(): ApiError {
    return new ApiError(403, 'forbidden', 'Administrator access required.');
  },
  notFound(code = 'not_found', message = 'Resource not found.'): ApiError {
    return new ApiError(404, code, message);
  },
  /**
   * 409 for a stale write. Pass `current` only when the caller holds the freshly
   * stored record; plain conflicts (duplicate key, scripted callers) omit it.
   */
  conflict(
    message = 'This record was modified by someone else. Reload and re-apply your changes.',
    current?: ConflictRecord,
  ): ApiError {
    return new ApiError(409, 'conflict', message, undefined, current);
  },
  inUse(message: string): ApiError {
    return new ApiError(409, 'in_use', message);
  },
  rateLimited(message: string): ApiError {
    return new ApiError(429, 'rate_limited', message);
  },
  internal(message = 'An unexpected error occurred.'): ApiError {
    return new ApiError(500, 'internal', message);
  },
};

/** Standard phrasing used across resources. */
export const FIELD_MESSAGES = {
  invalidEmail: 'Invalid email format.',
  emailOrPhoneRequired: 'At least one of email or phone is required.',
  conflictReload: 'This record was modified by someone else. Reload and re-apply your changes.',
} as const;
