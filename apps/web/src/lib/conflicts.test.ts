// Unit tests for the stale-write conflict guard (FR-CC-13 / AC-26).
// `toConflict` is what decides whether a rejected save offers the load-latest /
// re-apply prompt, so the negative cases matter as much as the happy path.
import { describe, expect, it } from 'vitest';
import type { Contact } from '@custotal/contracts/domain';
import { ApiError } from './api';
import { toConflict } from './conflicts';

function makeContact(overrides: Partial<Contact> = {}): Contact {
  return {
    id: 'c1',
    firstName: 'Grace',
    lastName: 'Hopper',
    status: 'active',
    accountLinks: [],
    createdAt: '2026-01-01T00:00:00.000Z',
    createdBy: 'u1',
    updatedAt: '2026-01-02T00:00:00.000Z',
    updatedBy: 'u1',
    ...overrides,
  };
}

function apiError(
  code: string,
  status: number,
  current?: unknown,
  message = 'This record was modified by someone else.',
): ApiError {
  const err = new ApiError(code, message, undefined, current);
  err.status = status;
  return err;
}

describe('toConflict', () => {
  it('returns the message and snapshot for a stale-write 409', () => {
    const current = makeContact();
    const result = toConflict<Contact>(apiError('conflict', 409, current));

    expect(result).toEqual({ message: 'This record was modified by someone else.', current });
  });

  it('ignores a 409 in_use, which carries no record', () => {
    expect(toConflict(apiError('in_use', 409))).toBeNull();
  });

  it('ignores a conflict status without the conflict code', () => {
    expect(toConflict(apiError('conflict', 400, makeContact()))).toBeNull();
  });

  it('ignores a 409 conflict that carries no snapshot (older server)', () => {
    expect(toConflict(apiError('conflict', 409))).toBeNull();
  });

  it('ignores a snapshot without a usable updatedAt token', () => {
    expect(toConflict(apiError('conflict', 409, { id: 'c1' }))).toBeNull();
    expect(
      toConflict(apiError('conflict', 409, { updatedAt: '2026-01-02T00:00:00.000Z' })),
    ).toBeNull();
    expect(toConflict(apiError('conflict', 409, null))).toBeNull();
    expect(toConflict(apiError('conflict', 409, 'c1'))).toBeNull();
  });

  it('ignores rejections that are not ApiErrors', () => {
    expect(toConflict(new Error('Changed elsewhere.'))).toBeNull();
    expect(toConflict(undefined)).toBeNull();
    expect(toConflict({ status: 409, code: 'conflict' })).toBeNull();
  });
});
