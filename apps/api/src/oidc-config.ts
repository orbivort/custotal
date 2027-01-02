// Pure OIDC configuration parsing. Kept free of environment loading and other
// runtime side effects so the API's startup validation and `scripts/check-env.ts`
// enforce exactly the same rules.
export type OidcEnvironment = 'production' | 'staging' | 'development' | 'test';

export type OidcAlgorithm =
  'RS256' | 'RS384' | 'RS512' | 'PS256' | 'PS384' | 'PS512' | 'ES256' | 'ES384' | 'ES512' | 'EdDSA';

const OIDC_ALGORITHMS: readonly OidcAlgorithm[] = [
  'RS256',
  'RS384',
  'RS512',
  'PS256',
  'PS384',
  'PS512',
  'ES256',
  'ES384',
  'ES512',
  'EdDSA',
];

type OidcEnv = Record<string, string | undefined>;

interface OidcBase {
  enabled: boolean;
  displayName: string;
}

export interface OidcDisabledConfig extends OidcBase {
  enabled: false;
}

export interface OidcEnabledConfig extends OidcBase {
  enabled: true;
  issuerUrl: URL;
  clientId: string;
  clientSecret: string;
  redirectUri: URL;
  scopes: readonly string[];
  roleClaim: readonly string[];
  roleMap: Readonly<Record<'admin' | 'manager' | 'rep' | 'readonly', readonly string[]>>;
  idTokenAlg: OidcAlgorithm;
  sessionMaxHours: number;
}

export type OidcConfig = OidcDisabledConfig | OidcEnabledConfig;

const CONTROL_CHARS = /\p{Cc}/u;
const SCOPE_TOKEN = /^[\u0021\u0023-\u005B\u005D-\u007E]+$/;
const ROLE_SEGMENT = /^[A-Za-z0-9_-]+$/;
const FORBIDDEN_CLAIM_SEGMENTS = new Set(['__proto__', 'constructor', 'prototype']);

function bool(value: string | undefined, fallback: boolean): boolean {
  if (value === undefined) return fallback;
  return ['1', 'true', 'yes', 'on'].includes(value.trim().toLowerCase());
}

function requiredString(name: string, value: string | undefined, maxLength: number): string {
  const trimmed = (value ?? '').trim();
  if (!trimmed) throw new Error(`${name} is required when OIDC_ENABLED is true.`);
  if (trimmed.length > maxLength)
    throw new Error(`${name} is longer than ${maxLength} characters.`);
  if (CONTROL_CHARS.test(trimmed)) throw new Error(`${name} contains control characters.`);
  return trimmed;
}

function oidcUrl(name: string, value: string | undefined, nodeEnv: OidcEnvironment): URL {
  const raw = requiredString(name, value, 2048);
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error(`${name} must be an absolute URL.`);
  }
  if (url.username || url.password) {
    throw new Error(`${name} must not contain credentials.`);
  }
  if (url.search || url.hash) {
    throw new Error(`${name} must not contain a query string or fragment.`);
  }
  const loopback =
    url.hostname === 'localhost' || url.hostname === '127.0.0.1' || url.hostname === '[::1]';
  const allowHttp =
    (nodeEnv === 'development' || nodeEnv === 'test') && loopback && url.protocol === 'http:';
  if (url.protocol !== 'https:' && !allowHttp) {
    throw new Error(
      `${name} must use HTTPS (HTTP is allowed only for loopback in development/tests).`,
    );
  }
  return url;
}

function oidcInteger(
  name: string,
  value: string | undefined,
  fallback: number,
  min: number,
  max: number,
): number {
  if (value === undefined || value.trim() === '') return fallback;
  const raw = value.trim();
  if (!/^\d+$/.test(raw)) throw new Error(`${name} must be a whole number.`);
  const parsed = Number(raw);
  if (!Number.isSafeInteger(parsed) || parsed < min || parsed > max) {
    throw new Error(`${name} must be between ${min} and ${max}.`);
  }
  return parsed;
}

function parseScopes(value: string | undefined): readonly string[] {
  const raw = (value ?? 'openid profile email').trim();
  if (!raw) throw new Error('OIDC_SCOPES must include openid and email.');
  const scopes = Array.from(new Set(raw.split(/\s+/)));
  if (
    scopes.length > 20 ||
    scopes.some((scope) => !SCOPE_TOKEN.test(scope) || scope.length > 100)
  ) {
    throw new Error('OIDC_SCOPES contains an invalid scope token.');
  }
  if (!scopes.includes('openid') || !scopes.includes('email')) {
    throw new Error('OIDC_SCOPES must include openid and email.');
  }
  if (scopes.includes('offline_access')) {
    throw new Error(
      'OIDC_SCOPES must not request offline_access; Custotal does not store refresh tokens.',
    );
  }
  return scopes;
}

function parseRoleClaim(value: string | undefined): readonly string[] {
  const raw = requiredString('OIDC_ROLE_CLAIM', value, 200);
  const segments = raw.split('.');
  if (
    segments.length === 0 ||
    segments.length > 8 ||
    segments.some((segment) => !ROLE_SEGMENT.test(segment) || FORBIDDEN_CLAIM_SEGMENTS.has(segment))
  ) {
    throw new Error('OIDC_ROLE_CLAIM must be a dot-separated path of simple claim names.');
  }
  return segments;
}

function parseMappedRoles(name: string, value: string | undefined): readonly string[] {
  if (value === undefined || value.trim() === '') return [];
  const values = value.split(',').map((entry) => entry.trim());
  if (values.some((entry) => !entry || entry.length > 100 || CONTROL_CHARS.test(entry))) {
    throw new Error(`${name} must be a comma-separated list of non-empty role names.`);
  }
  return Array.from(new Set(values));
}

function parseRoleMap(env: OidcEnv): OidcEnabledConfig['roleMap'] {
  const keys = {
    admin: 'OIDC_MAP_ADMIN',
    manager: 'OIDC_MAP_MANAGER',
    rep: 'OIDC_MAP_REP',
    readonly: 'OIDC_MAP_READONLY',
  } as const;
  const roleMap = {
    admin: parseMappedRoles(keys.admin, env[keys.admin]),
    manager: parseMappedRoles(keys.manager, env[keys.manager]),
    rep: parseMappedRoles(keys.rep, env[keys.rep]),
    readonly: parseMappedRoles(keys.readonly, env[keys.readonly]),
  };
  const seen = new Set<string>();
  for (const role of Object.keys(roleMap) as (keyof typeof roleMap)[]) {
    for (const idpRole of roleMap[role]) {
      if (seen.has(idpRole)) {
        throw new Error(`Keycloak role "${idpRole}" is mapped to more than one Custotal role.`);
      }
      seen.add(idpRole);
    }
  }
  if (seen.size === 0) {
    throw new Error('At least one OIDC_MAP_* role mapping is required when OIDC_ENABLED is true.');
  }
  return roleMap;
}

/** Pure so startup validation and unit tests use exactly the same rules. */
export function parseOidcConfig(env: OidcEnv, nodeEnv: OidcEnvironment): OidcConfig {
  const enabled = bool(env.OIDC_ENABLED, false);
  if (!enabled) return { enabled: false, displayName: 'SSO' };
  const displayName = requiredString('OIDC_DISPLAY_NAME', env.OIDC_DISPLAY_NAME ?? 'SSO', 80);

  const clientId = requiredString('OIDC_CLIENT_ID', env.OIDC_CLIENT_ID, 255);
  const secret = env.OIDC_CLIENT_SECRET ?? '';
  if (secret.trim() === '' || secret.length < 16) {
    throw new Error('OIDC_CLIENT_SECRET must be set to a secret of at least 16 characters.');
  }
  if (secret !== secret.trim() || CONTROL_CHARS.test(secret)) {
    throw new Error(
      'OIDC_CLIENT_SECRET must not contain surrounding whitespace or control characters.',
    );
  }
  const redirectUri = oidcUrl('OIDC_REDIRECT_URI', env.OIDC_REDIRECT_URI, nodeEnv);
  if (redirectUri.pathname !== '/api/auth/oidc/callback') {
    throw new Error('OIDC_REDIRECT_URI must point at /api/auth/oidc/callback.');
  }
  const algRaw = (env.OIDC_ID_TOKEN_ALG ?? 'RS256').trim();
  if (!OIDC_ALGORITHMS.includes(algRaw as OidcAlgorithm)) {
    throw new Error(`OIDC_ID_TOKEN_ALG must be one of: ${OIDC_ALGORITHMS.join(', ')}.`);
  }

  return {
    enabled: true,
    displayName,
    issuerUrl: oidcUrl('OIDC_ISSUER_URL', env.OIDC_ISSUER_URL, nodeEnv),
    clientId,
    clientSecret: secret,
    redirectUri,
    scopes: parseScopes(env.OIDC_SCOPES),
    roleClaim: parseRoleClaim(env.OIDC_ROLE_CLAIM),
    roleMap: parseRoleMap(env),
    idTokenAlg: algRaw as OidcAlgorithm,
    sessionMaxHours: oidcInteger('OIDC_SESSION_MAX_HOURS', env.OIDC_SESSION_MAX_HOURS, 8, 1, 168),
  };
}
