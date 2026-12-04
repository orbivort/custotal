// Optimistic-concurrency help for the SPA (FR-CC-13 / AC-26).
//
// A stale write is rejected with `409 conflict` and the record as currently
// stored in `error.current`. Every other failure (a validation 400, an
// `in_use` 409, an expired session) must keep its existing handling, so the
// detection lives here as one pure, unit-testable guard rather than being
// repeated in each form.
import { ApiError } from './api';

/** A stale-write conflict plus the server's copy of the record. */
export interface ConflictInfo<T extends { updatedAt: string }> {
  /** Server-provided, already user-facing explanation. */
  message: string;
  current: T;
}

/** Minimal shape check: every conflict snapshot is a record with an `updatedAt` token. */
function isRecordSnapshot(value: unknown): value is { id: string; updatedAt: string } {
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value as { id?: unknown; updatedAt?: unknown };
  return typeof candidate.id === 'string' && typeof candidate.updatedAt === 'string';
}

/**
 * Narrows a rejection to the server snapshot of a stale-write conflict.
 * Returns null for anything else — including a 409 `in_use`, which carries no
 * record and must not offer a re-apply.
 */
export function toConflict<T extends { updatedAt: string }>(err: unknown): ConflictInfo<T> | null {
  if (!(err instanceof ApiError)) return null;
  if (err.status !== 409 || err.code !== 'conflict') return null;
  if (!isRecordSnapshot(err.current)) return null;
  // The wire payload is validated by the API's serializer, so the caller's entity
  // type is the only thing this guard cannot prove at runtime.
  return { message: err.message, current: err.current as unknown as T };
}
