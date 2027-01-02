import { describe, expect, it } from 'vitest';
import type { Role, User } from './domain.ts';
import { ALL_ROLES, canEditRole, canMutateOwnerScoped, canViewOwnerScoped } from './rbac.ts';

function user(role: Role, id = 'u1'): User {
  return { id, name: 'Test User', email: 'test@example.com', role, authMethod: 'local' };
}

describe('ALL_ROLES', () => {
  it('lists every role exactly once', () => {
    expect(new Set(ALL_ROLES).size).toBe(ALL_ROLES.length);
    expect([...ALL_ROLES].sort()).toEqual(['admin', 'manager', 'readonly', 'rep']);
  });
});

describe('canEditRole', () => {
  it.each(['admin', 'manager', 'rep'] as const)('lets %s mutate records', (role) => {
    expect(canEditRole(role)).toBe(true);
  });

  it('denies readonly', () => {
    expect(canEditRole('readonly')).toBe(false);
  });
});

describe('canViewOwnerScoped', () => {
  it.each(['admin', 'manager', 'readonly'] as const)('lets %s see any owner', (role) => {
    expect(canViewOwnerScoped(user(role), 'someone-else')).toBe(true);
  });

  it('lets a rep see their own records', () => {
    expect(canViewOwnerScoped(user('rep', 'rep-1'), 'rep-1')).toBe(true);
  });

  it('hides another rep’s records from a rep', () => {
    expect(canViewOwnerScoped(user('rep', 'rep-1'), 'rep-2')).toBe(false);
  });
});

describe('canMutateOwnerScoped', () => {
  it.each(['admin', 'manager'] as const)('lets %s mutate any owner’s record', (role) => {
    expect(canMutateOwnerScoped(user(role), ['someone-else'])).toBe(true);
    expect(canMutateOwnerScoped(user(role), [])).toBe(true);
  });

  it('denies readonly', () => {
    expect(canMutateOwnerScoped(user('readonly', 'rep-1'), ['rep-1'])).toBe(false);
  });

  it('lets a rep mutate a record they own', () => {
    expect(canMutateOwnerScoped(user('rep', 'rep-1'), ['rep-1'])).toBe(true);
  });

  it('lets a rep mutate a record owned by any of several owners', () => {
    expect(canMutateOwnerScoped(user('rep', 'rep-1'), ['rep-2', 'rep-1', 'rep-3'])).toBe(true);
  });

  it('denies a rep mutating another rep’s record', () => {
    expect(canMutateOwnerScoped(user('rep', 'rep-1'), ['rep-2'])).toBe(false);
  });

  it('denies a rep when the record exposes no owner', () => {
    expect(canMutateOwnerScoped(user('rep', 'rep-1'), [])).toBe(false);
  });
});
