// Request logs must not retain OIDC protocol data. Authorization codes are
// bearer material until exchanged, and callback parameters can carry provider
// text that should not be copied into log storage.
const SENSITIVE_QUERY_KEY = /(token|secret|password|code|state|nonce|error_description)/i;

export function redactSensitiveUrl(raw: string): string {
  const queryAt = raw.indexOf('?');
  if (queryAt === -1) return raw;
  const path = raw.slice(0, queryAt);
  const query = raw.slice(queryAt + 1);
  if (!query) return path;
  if (path.startsWith('/api/auth/oidc')) return `${path}?[redacted]`;

  let changed = false;
  const params = new URLSearchParams(query);
  for (const key of Array.from(new Set(Array.from(params.keys())))) {
    if (SENSITIVE_QUERY_KEY.test(key)) {
      params.set(key, '[redacted]');
      changed = true;
    }
  }
  if (!changed) return raw;
  return `${path}?${params.toString()}`;
}

/** Redacts parsed query values; OIDC routes hide the entire query bag. */
export function redactQueryObject(rawUrl: string, query: unknown): unknown {
  if (rawUrl.startsWith('/api/auth/oidc')) return '[redacted]';
  if (query === null || typeof query !== 'object' || Array.isArray(query)) return query;
  const result: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(query as Record<string, unknown>)) {
    result[key] = SENSITIVE_QUERY_KEY.test(key) ? '[redacted]' : value;
  }
  return result;
}
