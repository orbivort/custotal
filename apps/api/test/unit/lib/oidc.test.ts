import { describe, expect, it } from 'vitest';
import { mapOidcRoles, readClaim, readRoleClaim, safeReturnTo } from '../../../src/lib/oidc.ts';

const ROLE_MAP = {
  admin: ['kc-admin'],
  manager: ['kc-manager'],
  rep: ['kc-rep'],
  readonly: ['kc-viewer'],
} as const;

describe('readClaim', () => {
  it('reads own nested properties only', () => {
    const claims = { resource_access: { custotal: { roles: ['kc-rep'] } } };
    expect(readClaim(claims, ['resource_access', 'custotal', 'roles'])).toEqual(['kc-rep']);
    expect(readClaim(claims, ['toString'])).toBeUndefined();
    expect(readClaim(claims, ['resource_access', 'toString'])).toBeUndefined();
    expect(readClaim(claims, ['resource_access', 'custotal', 'roles', '0'])).toBeUndefined();
    expect(readClaim(claims, ['missing', 'deeper'])).toBeUndefined();
    expect(readClaim({ a: null }, ['a', 'b'])).toBeUndefined();
  });

  it('does not walk through arrays', () => {
    expect(readClaim({ groups: [{ roles: ['x'] }] }, ['groups', 'roles'])).toBeUndefined();
  });
});

describe('readRoleClaim', () => {
  const path = ['resource_access', 'custotal', 'roles'];

  it('returns an empty list when the claim is absent', () => {
    expect(readRoleClaim({}, path)).toEqual([]);
  });

  it('returns valid string arrays', () => {
    expect(
      readRoleClaim({ resource_access: { custotal: { roles: ['kc-rep', 'kc-admin'] } } }, path),
    ).toEqual(['kc-rep', 'kc-admin']);
    expect(readRoleClaim({ resource_access: { custotal: { roles: [] } } }, path)).toEqual([]);
  });

  it('rejects malformed values instead of coercing them', () => {
    const cases: unknown[] = [
      'kc-admin',
      { role: 'kc-admin' },
      [1],
      [''],
      ['x'.repeat(101)],
      ['kc-rep\nkc-admin'],
      Array.from({ length: 101 }, () => 'kc-rep'),
    ];
    for (const roles of cases) {
      const claims = { resource_access: { custotal: { roles } } };
      expect(readRoleClaim(claims, path)).toBeNull();
    }
  });
});

describe('mapOidcRoles', () => {
  it('maps exact, case-sensitive names', () => {
    expect(mapOidcRoles(['kc-admin'], ROLE_MAP)).toBe('admin');
    expect(mapOidcRoles(['KC-ADMIN'], ROLE_MAP)).toBeNull();
    expect(mapOidcRoles(['unknown'], ROLE_MAP)).toBeNull();
    expect(mapOidcRoles([], ROLE_MAP)).toBeNull();
  });

  it('picks the highest local role when several mapped roles are present', () => {
    expect(mapOidcRoles(['kc-viewer', 'kc-rep', 'kc-manager', 'kc-admin'], ROLE_MAP)).toBe('admin');
    expect(mapOidcRoles(['kc-viewer', 'kc-rep', 'kc-manager'], ROLE_MAP)).toBe('manager');
    expect(mapOidcRoles(['kc-viewer', 'kc-rep'], ROLE_MAP)).toBe('rep');
    expect(mapOidcRoles(['kc-viewer'], ROLE_MAP)).toBe('readonly');
  });
});

describe('safeReturnTo', () => {
  const app = 'https://crm.example';

  it('accepts same-origin relative application paths with query and hash', () => {
    expect(safeReturnTo('/', app)).toBe('/');
    expect(safeReturnTo('/contacts?q=acme#top', app)).toBe('/contacts?q=acme#top');
    expect(safeReturnTo('/opportunities/123?tab=timeline', app)).toBe(
      '/opportunities/123?tab=timeline',
    );
    expect(safeReturnTo('/contacts?next=/login', app)).toBe('/contacts?next=/login');
  });

  it.each([
    undefined,
    null,
    '',
    'https://evil.example/',
    '//evil.example/',
    '/\\evil.example',
    'javascript:alert(1)',
    '/%2f%2fevil.example',
    '/%5cevil.example',
    '/foo%2fbar',
    '/contacts\r\nLocation: https://evil.example',
    '/contacts\u0000',
    `/${'a'.repeat(2050)}`,
  ])('falls back to / for %j', (value) => {
    expect(safeReturnTo(value, app)).toBe('/');
  });

  it('blocks auth, API and loop-prone destinations', () => {
    for (const path of [
      '/login',
      '/login?returnTo=/contacts',
      '/login/anything',
      '/api',
      '/api/',
      '/api/auth/me',
      '/invite/accept?token=x',
      '/reset-password?token=x',
      '/a/../login',
      '/%2e%2e/login',
    ]) {
      expect(safeReturnTo(path, app)).toBe('/');
    }
  });

  it('rejects paths that resolve to another origin', () => {
    expect(safeReturnTo('/contacts', 'not a url')).toBe('/');
    expect(safeReturnTo('/\\@evil.example', app)).toBe('/');
  });
});
