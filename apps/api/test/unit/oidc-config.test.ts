import { describe, expect, it } from 'vitest';
import { parseOidcConfig, type OidcEnvironment } from '../../src/oidc-config.ts';

const VALID = {
  OIDC_ENABLED: 'true',
  OIDC_ISSUER_URL: 'https://keycloak.example/realms/custotal',
  OIDC_CLIENT_ID: 'custotal',
  OIDC_CLIENT_SECRET: 'a-long-enough-client-secret',
  OIDC_REDIRECT_URI: 'https://crm.example/api/auth/oidc/callback',
  OIDC_ROLE_CLAIM: 'resource_access.custotal.roles',
  OIDC_MAP_ADMIN: 'custotal-admin',
  OIDC_MAP_MANAGER: 'custotal-manager',
  OIDC_MAP_REP: 'custotal-rep',
  OIDC_MAP_READONLY: 'custotal-viewer',
} satisfies Record<string, string>;

function parse(
  overrides: Record<string, string | undefined> = {},
  nodeEnv: OidcEnvironment = 'production',
) {
  return parseOidcConfig({ ...VALID, ...overrides }, nodeEnv);
}

describe('parseOidcConfig', () => {
  it('is disabled by default and surfaces only a display label', () => {
    const config = parseOidcConfig({}, 'production');
    expect(config).toEqual({ enabled: false, displayName: 'SSO' });
  });

  it('parses a complete production configuration with safe defaults', () => {
    const config = parse({}, 'production');
    expect(config.enabled).toBe(true);
    if (!config.enabled) throw new Error('expected enabled config');
    expect(config.issuerUrl.href).toBe('https://keycloak.example/realms/custotal');
    expect(config.redirectUri.href).toBe('https://crm.example/api/auth/oidc/callback');
    expect(config.displayName).toBe('SSO');
    expect(config.scopes).toEqual(['openid', 'profile', 'email']);
    expect(config.roleClaim).toEqual(['resource_access', 'custotal', 'roles']);
    expect(config.idTokenAlg).toBe('RS256');
    expect(config.sessionMaxHours).toBe(8);
    expect(config.roleMap).toEqual({
      admin: ['custotal-admin'],
      manager: ['custotal-manager'],
      rep: ['custotal-rep'],
      readonly: ['custotal-viewer'],
    });
  });

  it.each([
    'OIDC_ISSUER_URL',
    'OIDC_CLIENT_ID',
    'OIDC_CLIENT_SECRET',
    'OIDC_REDIRECT_URI',
    'OIDC_ROLE_CLAIM',
  ])('rejects a missing %s', (key) => {
    expect(() => parse({ [key]: undefined })).toThrow();
    expect(() => parse({ [key]: '   ' })).toThrow();
  });

  it('rejects a short or padded client secret', () => {
    expect(() => parse({ OIDC_CLIENT_SECRET: 'short' })).toThrow(/at least 16/);
    expect(() => parse({ OIDC_CLIENT_SECRET: ' padded-secret-value ' })).toThrow(/whitespace/);
  });

  it('requires HTTPS outside loopback development/tests', () => {
    expect(() =>
      parse({ OIDC_ISSUER_URL: 'http://keycloak.example/realms/custotal' }, 'production'),
    ).toThrow(/HTTPS/);
    expect(() =>
      parse({ OIDC_REDIRECT_URI: 'http://crm.example/api/auth/oidc/callback' }, 'staging'),
    ).toThrow(/HTTPS/);
    expect(
      parse(
        {
          OIDC_ISSUER_URL: 'http://localhost:8080/realms/custotal',
          OIDC_REDIRECT_URI: 'http://localhost:4000/api/auth/oidc/callback',
        },
        'development',
      ).enabled,
    ).toBe(true);
    expect(
      parse({ OIDC_ISSUER_URL: 'http://127.0.0.1:8080/realms/custotal' }, 'test').enabled,
    ).toBe(true);
  });

  it('rejects credentials, query strings and fragments in URLs', () => {
    expect(() =>
      parse({ OIDC_ISSUER_URL: 'https://user:pass@keycloak.example/realms/custotal' }),
    ).toThrow(/credentials/);
    expect(() =>
      parse({ OIDC_ISSUER_URL: 'https://keycloak.example/realms/custotal?x=1' }),
    ).toThrow(/query/);
    expect(() =>
      parse({ OIDC_REDIRECT_URI: 'https://crm.example/api/auth/oidc/callback#frag' }),
    ).toThrow(/query/);
    expect(() => parse({ OIDC_REDIRECT_URI: 'not-a-url' })).toThrow(/absolute URL/);
  });

  it('pins the callback path', () => {
    expect(() => parse({ OIDC_REDIRECT_URI: 'https://crm.example/api/auth/oidc/other' })).toThrow(
      /callback/,
    );
  });

  it('validates scopes and refuses offline_access', () => {
    expect(() => parse({ OIDC_SCOPES: 'email profile' })).toThrow(/openid and email/);
    expect(() => parse({ OIDC_SCOPES: 'openid profile' })).toThrow(/openid and email/);
    expect(() => parse({ OIDC_SCOPES: 'openid email offline_access' })).toThrow(/offline_access/);
    expect(() => parse({ OIDC_SCOPES: 'openid email bad\\scope' })).toThrow(/invalid scope/);
    expect(parse({ OIDC_SCOPES: 'openid email openid' }).enabled).toBe(true);
  });

  it('rejects malformed or prototype-traversing role claim paths', () => {
    for (const claim of [
      'resource_access..roles',
      '.roles',
      'roles.',
      'resource_access[0].roles',
      '__proto__.roles',
      'constructor.roles',
      'prototype.roles',
      'a.b.c.d.e.f.g.h.i',
    ]) {
      expect(() => parse({ OIDC_ROLE_CLAIM: claim }), claim).toThrow(/role claim|dot-separated/i);
    }
  });

  it('requires at least one role mapping and rejects duplicate IdP role names', () => {
    expect(() =>
      parse({
        OIDC_MAP_ADMIN: '',
        OIDC_MAP_MANAGER: '',
        OIDC_MAP_REP: '',
        OIDC_MAP_READONLY: '',
      }),
    ).toThrow(/At least one/);
    expect(() => parse({ OIDC_MAP_ADMIN: 'shared', OIDC_MAP_REP: 'shared' })).toThrow(
      /more than one/,
    );
    expect(() => parse({ OIDC_MAP_ADMIN: 'role,,other' })).toThrow(/comma-separated/);
    expect(parse({ OIDC_MAP_ADMIN: ' admin-role , admin-role ' }).enabled).toBe(true);
  });

  it('validates the signing algorithm and session cap', () => {
    expect(() => parse({ OIDC_ID_TOKEN_ALG: 'HS256' })).toThrow(/OIDC_ID_TOKEN_ALG/);
    expect(() => parse({ OIDC_ID_TOKEN_ALG: 'none' })).toThrow(/OIDC_ID_TOKEN_ALG/);
    expect(parse({ OIDC_ID_TOKEN_ALG: 'ES256' }).enabled).toBe(true);
    expect(() => parse({ OIDC_SESSION_MAX_HOURS: '0' })).toThrow(/between 1 and 168/);
    expect(() => parse({ OIDC_SESSION_MAX_HOURS: '169' })).toThrow(/between 1 and 168/);
    expect(() => parse({ OIDC_SESSION_MAX_HOURS: '8.5' })).toThrow(/whole number/);
    expect(parse({ OIDC_SESSION_MAX_HOURS: '1' }).enabled).toBe(true);
  });
});
