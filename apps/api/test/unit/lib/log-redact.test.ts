import { describe, expect, it } from 'vitest';
import { redactQueryObject, redactSensitiveUrl } from '../../../src/lib/log-redact.ts';

describe('redactSensitiveUrl', () => {
  it('leaves URLs without a query untouched', () => {
    expect(redactSensitiveUrl('/api/accounts')).toBe('/api/accounts');
    expect(redactSensitiveUrl('/api/auth/oidc/callback')).toBe('/api/auth/oidc/callback');
    expect(redactSensitiveUrl('http://localhost:5173/contacts')).toBe(
      'http://localhost:5173/contacts',
    );
  });

  it('redacts the entire query on OIDC endpoints', () => {
    expect(redactSensitiveUrl('/api/auth/oidc/login?returnTo=%2Fcontacts')).toBe(
      '/api/auth/oidc/login?[redacted]',
    );
    expect(redactSensitiveUrl('/api/auth/oidc/callback?code=secret-code&state=secret-state')).toBe(
      '/api/auth/oidc/callback?[redacted]',
    );
    expect(redactSensitiveUrl('/api/auth/oidc/callback?')).toBe('/api/auth/oidc/callback');
  });

  it('redacts sensitive query keys but keeps unrelated ones', () => {
    expect(redactSensitiveUrl('/api/accounts?q=acme&token=abc&page=2')).toBe(
      '/api/accounts?q=acme&token=%5Bredacted%5D&page=2',
    );
    expect(
      redactSensitiveUrl('/api/auth/reset?password=secret&error_description=provider+text'),
    ).toBe('/api/auth/reset?password=%5Bredacted%5D&error_description=%5Bredacted%5D');
    expect(redactSensitiveUrl('/api/search?nonce=n&state=s&code=c&secret=x')).toBe(
      '/api/search?nonce=%5Bredacted%5D&state=%5Bredacted%5D&code=%5Bredacted%5D&secret=%5Bredacted%5D',
    );
  });

  it('does not mutate the path or non-sensitive queries', () => {
    expect(redactSensitiveUrl('/api/contacts?search=code&page=1')).toBe(
      '/api/contacts?search=code&page=1',
    );
    expect(redactSensitiveUrl('/api/auth/me')).toBe('/api/auth/me');
  });

  it('redacts decoded key variants and handles duplicate keys', () => {
    expect(redactSensitiveUrl('/api/x?to%6ben=a&to%6ben=b&q=ok')).toBe(
      '/api/x?token=%5Bredacted%5D&q=ok',
    );
  });
});

describe('redactQueryObject', () => {
  it('hides the whole query bag for OIDC routes', () => {
    expect(
      redactQueryObject('/api/auth/oidc/callback?code=c&state=s', { code: 'c', state: 's' }),
    ).toBe('[redacted]');
  });

  it('redacts sensitive keys in ordinary query objects and keeps the rest', () => {
    expect(
      redactQueryObject('/api/accounts?q=acme&token=abc', { q: 'acme', token: 'abc', page: '2' }),
    ).toEqual({ q: 'acme', token: '[redacted]', page: '2' });
  });

  it('returns non-object values unchanged', () => {
    expect(redactQueryObject('/api/accounts?q=acme', null)).toBeNull();
    expect(redactQueryObject('/api/accounts?q=acme', 'raw')).toBe('raw');
    expect(redactQueryObject('/api/accounts?q=acme', ['a'])).toEqual(['a']);
  });
});
