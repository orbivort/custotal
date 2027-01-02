// Pure OIDC claim and redirect helpers. Keeping these free of network and
// database access lets unit tests exercise the security decisions directly.
import type { Role } from '@custotal/contracts/domain';

const MAX_CLAIM_VALUES = 100;
const MAX_CLAIM_VALUE_LENGTH = 100;
const CONTROL_CHARS = /\p{Cc}/u;

/** Reads an own-property path from parsed claims; arrays are only valid at the end. */
export function readClaim(claims: Record<string, unknown>, path: readonly string[]): unknown {
  let current: unknown = claims;
  for (const segment of path) {
    if (typeof current !== 'object' || current === null || Array.isArray(current)) return undefined;
    if (!Object.hasOwn(current, segment)) return undefined;
    current = (current as Record<string, unknown>)[segment];
  }
  return current;
}

/**
 * Returns the string array at a claim path, or null when it is missing or
 * malformed. Role values are bounded because the token is attacker-influenced
 * until the provider's signature is verified and the IdP itself is only one
 * trust boundary away.
 */
export function readRoleClaim(
  claims: Record<string, unknown>,
  path: readonly string[],
): readonly string[] | null {
  const value = readClaim(claims, path);
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > MAX_CLAIM_VALUES) return null;
  const roles: string[] = [];
  for (const entry of value) {
    if (
      typeof entry !== 'string' ||
      entry.length === 0 ||
      entry.length > MAX_CLAIM_VALUE_LENGTH ||
      CONTROL_CHARS.test(entry)
    ) {
      return null;
    }
    roles.push(entry);
  }
  return roles;
}

/** Exact mapping; a user with several mapped roles gets the highest local role. */
export function mapOidcRoles(
  idpRoles: readonly string[],
  roleMap: Readonly<Record<Role, readonly string[]>>,
): Role | null {
  const granted = new Set(idpRoles);
  for (const role of ['admin', 'manager', 'rep', 'readonly'] as const) {
    if (roleMap[role].some((idpRole) => granted.has(idpRole))) return role;
  }
  return null;
}

/**
 * Accepts only a same-origin relative application path. Anything else falls
 * back to the dashboard rather than being reflected into a redirect.
 */
export function safeReturnTo(value: string | undefined | null, appPublicUrl: string): string {
  if (!value) return '/';
  if (
    value.length > 2048 ||
    !value.startsWith('/') ||
    value.startsWith('//') ||
    value.includes('\\') ||
    CONTROL_CHARS.test(value) ||
    /%2f|%5c/i.test(value)
  ) {
    return '/';
  }
  let base: URL;
  let target: URL;
  try {
    base = new URL(appPublicUrl);
    target = new URL(value, base);
  } catch {
    return '/';
  }
  if (target.origin !== base.origin) return '/';
  const path = target.pathname;
  if (
    path === '/login' ||
    path.startsWith('/login/') ||
    path === '/api' ||
    path.startsWith('/api/') ||
    path === '/invite/accept' ||
    path === '/reset-password'
  ) {
    return '/';
  }
  return `${path}${target.search}${target.hash}`;
}
