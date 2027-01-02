// Unit tests for the SPA-side role helpers (FR-CC-02).
// `canMutateContact` mirrors the API's contact guard, so the negative cases
// matter as much as the happy path: a rep must not be offered Edit/Delete for a
// contact they neither created nor reach through an owned account.
import { describe, expect, it } from 'vitest';
import type { Contact, Role, User } from '@custotal/contracts/domain';
import { canMutateContact, canMutateOwnerScoped, canWrite } from './rbac';

function user(role: Role, id = 'u1'): User {
  return { id, name: 'Test User', email: 'test@example.com', role, authMethod: 'local' };
}

const ACCOUNTS = [
  { id: 'acc1', ownerId: 'u1' },
  { id: 'acc2', ownerId: 'u2' },
];

function contact(overrides: Partial<Contact> = {}): Contact {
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

describe('canWrite', () => {
  it('is false without a session', () => {
    expect(canWrite(null)).toBe(false);
  });

  it('is false for readonly', () => {
    expect(canWrite(user('readonly'))).toBe(false);
  });

  it.each(['admin', 'manager', 'rep'] as const)('is true for %s', (role) => {
    expect(canWrite(user(role))).toBe(true);
  });
});

describe('canMutateOwnerScoped', () => {
  it('lets a rep through only for an owner id they hold', () => {
    expect(canMutateOwnerScoped(user('rep', 'u1'), ['u2', 'u1'])).toBe(true);
    expect(canMutateOwnerScoped(user('rep', 'u1'), ['u2'])).toBe(false);
  });
});

describe('canMutateContact', () => {
  it('lets the creator edit an unlinked contact', () => {
    expect(canMutateContact(user('rep', 'u1'), contact({ createdBy: 'u1' }), ACCOUNTS)).toBe(true);
  });

  it('lets the owner of a linked account edit the contact', () => {
    const linked = contact({
      createdBy: 'u2',
      accountLinks: [{ accountId: 'acc1', primary: true, role: '' }],
    });
    expect(canMutateContact(user('rep', 'u1'), linked, ACCOUNTS)).toBe(true);
  });

  it('denies a rep who neither created the contact nor owns a linked account', () => {
    const linked = contact({
      createdBy: 'u2',
      accountLinks: [{ accountId: 'acc2', primary: true, role: '' }],
    });
    expect(canMutateContact(user('rep', 'u1'), linked, ACCOUNTS)).toBe(false);
  });

  it('denies a rep for a linked account missing from the meta index', () => {
    const linked = contact({
      createdBy: 'u2',
      accountLinks: [{ accountId: 'unknown', primary: true, role: '' }],
    });
    expect(canMutateContact(user('rep', 'u1'), linked, ACCOUNTS)).toBe(false);
  });

  it.each(['admin', 'manager'] as const)('lets %s edit any contact', (role) => {
    expect(canMutateContact(user(role, 'u9'), contact(), ACCOUNTS)).toBe(true);
  });

  it('denies readonly', () => {
    expect(canMutateContact(user('readonly', 'u1'), contact(), ACCOUNTS)).toBe(false);
  });

  it('denies anonymous callers', () => {
    expect(canMutateContact(null, contact(), ACCOUNTS)).toBe(false);
  });
});
