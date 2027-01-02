// Pure parser for automation configuration, kept separate from config.ts so
// scripts can validate operator policy without importing the database config.
import { parseCidr, type CidrRule } from './lib/ip-policy.ts';

export interface WebhookKey {
  id: string;
  key: Buffer;
}

export interface AutomationConfig {
  enabled: boolean;
  tokenTtlSeconds: number;
  workerEnabled: boolean;
  webhookAllowedOrigins: string[];
  webhookAllowedCidrs: CidrRule[];
  webhookKeys: WebhookKey[];
  webhookActiveKeyId: string | null;
  webhooksEnabled: boolean;
}

function bool(value: string | undefined, fallback: boolean): boolean {
  if (value === undefined) return fallback;
  return ['1', 'true', 'yes', 'on'].includes(value.trim().toLowerCase());
}

function splitList(value: string | undefined): string[] {
  return (value ?? '')
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean);
}

function parseOrigin(raw: string): string {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error(`Invalid automation webhook origin "${raw}".`);
  }
  if (url.protocol !== 'https:') {
    throw new Error(`Automation webhook origins must use https: "${raw}".`);
  }
  if (url.username || url.password || url.search || url.hash) {
    throw new Error(
      `Automation webhook origins must not contain credentials, query or fragment: "${raw}".`,
    );
  }
  if (url.pathname !== '/' && url.pathname !== '') {
    throw new Error(`Automation webhook origins must not contain a path: "${raw}".`);
  }
  return url.origin;
}

function parseKeyring(
  raw: string | undefined,
  activeRaw: string | undefined,
): { keys: WebhookKey[]; active: string | null } {
  const keys: WebhookKey[] = [];
  const seen = new Set<string>();
  for (const entry of splitList(raw)) {
    const separator = entry.indexOf(':');
    if (separator <= 0) {
      throw new Error('AUTOMATION_WEBHOOK_KEYS entries must have the form keyId:base64.');
    }
    const id = entry.slice(0, separator).trim();
    const encoded = entry.slice(separator + 1).trim();
    if (!/^[A-Za-z0-9_-]{1,32}$/.test(id)) {
      throw new Error(`Invalid automation webhook key id "${id}".`);
    }
    if (seen.has(id)) throw new Error(`Duplicate automation webhook key id "${id}".`);
    if (!/^[A-Za-z0-9+/_-]+={0,2}$/.test(encoded)) {
      throw new Error(`Invalid base64 for automation webhook key "${id}".`);
    }
    const key = Buffer.from(encoded, 'base64');
    if (key.length !== 32) {
      throw new Error(`Automation webhook key "${id}" must decode to 32 bytes.`);
    }
    seen.add(id);
    keys.push({ id, key });
  }

  const active = (activeRaw ?? '').trim();
  if (keys.length === 0) {
    if (active) {
      throw new Error('AUTOMATION_WEBHOOK_ACTIVE_KEY is set but AUTOMATION_WEBHOOK_KEYS is empty.');
    }
    return { keys, active: null };
  }
  const selected = active || (keys.length === 1 ? keys[0]!.id : '');
  if (!selected || !keys.some((key) => key.id === selected)) {
    throw new Error('AUTOMATION_WEBHOOK_ACTIVE_KEY must name one of AUTOMATION_WEBHOOK_KEYS.');
  }
  return { keys, active: selected };
}

export function parseAutomationConfig(
  source: NodeJS.ProcessEnv,
  nodeEnv: string,
): AutomationConfig {
  const enabled = bool(source.AUTOMATION_ENABLED, false);
  const ttlRaw = source.AUTOMATION_TOKEN_TTL_SECONDS;
  const tokenTtlSeconds = ttlRaw === undefined ? 900 : Number(ttlRaw);
  if (!Number.isInteger(tokenTtlSeconds) || tokenTtlSeconds < 60 || tokenTtlSeconds > 3600) {
    throw new Error('AUTOMATION_TOKEN_TTL_SECONDS must be an integer between 60 and 3600.');
  }

  const origins = Array.from(
    new Set(splitList(source.AUTOMATION_WEBHOOK_ALLOWED_ORIGINS).map(parseOrigin)),
  );
  const cidrs: CidrRule[] = [];
  for (const raw of splitList(source.AUTOMATION_WEBHOOK_ALLOWED_CIDRS)) {
    const rule = parseCidr(raw);
    if (!rule) throw new Error(`Invalid CIDR in AUTOMATION_WEBHOOK_ALLOWED_CIDRS: "${raw}".`);
    cidrs.push(rule);
  }
  const { keys, active } = parseKeyring(
    source.AUTOMATION_WEBHOOK_KEYS,
    source.AUTOMATION_WEBHOOK_ACTIVE_KEY,
  );
  const webhooksEnabled = enabled && origins.length > 0 && keys.length > 0 && active !== null;
  const workerEnabled = bool(source.AUTOMATION_WORKER_ENABLED, enabled && nodeEnv !== 'test');

  return {
    enabled,
    tokenTtlSeconds,
    workerEnabled: webhooksEnabled && workerEnabled,
    webhookAllowedOrigins: origins,
    webhookAllowedCidrs: cidrs,
    webhookKeys: keys,
    webhookActiveKeyId: active,
    webhooksEnabled,
  };
}
