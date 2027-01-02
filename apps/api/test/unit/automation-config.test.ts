import { describe, expect, it } from 'vitest';
import { parseAutomationConfig } from '../../src/automation-config.ts';

const VALID_KEY = Buffer.alloc(32, 7).toString('base64');
const VALID = {
  AUTOMATION_ENABLED: 'true',
  AUTOMATION_WEBHOOK_ALLOWED_ORIGINS: 'https://n8n.example.com',
  AUTOMATION_WEBHOOK_KEYS: `primary:${VALID_KEY}`,
} satisfies Record<string, string>;

function parse(overrides: Record<string, string | undefined> = {}, nodeEnv = 'production') {
  return parseAutomationConfig({ ...VALID, ...overrides }, nodeEnv);
}

describe('parseAutomationConfig', () => {
  it('is disabled by default with no webhook surface', () => {
    const config = parseAutomationConfig({}, 'production');
    expect(config).toEqual({
      enabled: false,
      tokenTtlSeconds: 900,
      workerEnabled: false,
      webhookAllowedOrigins: [],
      webhookAllowedCidrs: [],
      webhookKeys: [],
      webhookActiveKeyId: null,
      webhooksEnabled: false,
    });
  });

  it('parses a complete webhook configuration', () => {
    const config = parse({
      AUTOMATION_WEBHOOK_ALLOWED_CIDRS: '10.0.0.0/8, 192.168.1.0/24',
      AUTOMATION_WEBHOOK_KEYS: `primary:${VALID_KEY},fallback:${Buffer.alloc(32, 9).toString('base64')}`,
      AUTOMATION_WEBHOOK_ACTIVE_KEY: 'fallback',
    });
    expect(config.enabled).toBe(true);
    expect(config.webhooksEnabled).toBe(true);
    expect(config.workerEnabled).toBe(true);
    expect(config.webhookAllowedOrigins).toEqual(['https://n8n.example.com']);
    expect(config.webhookAllowedCidrs).toHaveLength(2);
    expect(config.webhookKeys.map((key) => key.id)).toEqual(['primary', 'fallback']);
    expect(config.webhookActiveKeyId).toBe('fallback');
  });

  it('defaults the active key when the keyring has one entry', () => {
    expect(parse().webhookActiveKeyId).toBe('primary');
  });

  it('normalizes origins and drops duplicates', () => {
    const config = parse({
      AUTOMATION_WEBHOOK_ALLOWED_ORIGINS: 'https://n8n.example.com/,https://n8n.example.com:443',
    });
    expect(config.webhookAllowedOrigins).toEqual(['https://n8n.example.com']);
  });

  it('refuses worker delivery when origins or keys are missing', () => {
    expect(parse({ AUTOMATION_WEBHOOK_ALLOWED_ORIGINS: '' }).webhooksEnabled).toBe(false);
    expect(parse({ AUTOMATION_WEBHOOK_KEYS: undefined }).webhooksEnabled).toBe(false);
  });

  it('disables the worker in test environment by default', () => {
    const config = parseAutomationConfig({ ...VALID }, 'test');
    expect(config.workerEnabled).toBe(false);
    expect(config.webhooksEnabled).toBe(true);
  });

  it('honours an explicit worker flag', () => {
    expect(parse({ AUTOMATION_WORKER_ENABLED: 'false' }).workerEnabled).toBe(false);
    expect(
      parseAutomationConfig(
        { AUTOMATION_ENABLED: 'true', AUTOMATION_WORKER_ENABLED: 'true' },
        'production',
      ).workerEnabled,
    ).toBe(false);
  });

  it('rejects token lifetimes outside 60-3600', () => {
    expect(() => parse({ AUTOMATION_TOKEN_TTL_SECONDS: '59' })).toThrow();
    expect(() => parse({ AUTOMATION_TOKEN_TTL_SECONDS: '3601' })).toThrow();
    expect(() => parse({ AUTOMATION_TOKEN_TTL_SECONDS: 'abc' })).toThrow();
    expect(parse({ AUTOMATION_TOKEN_TTL_SECONDS: '3600' }).tokenTtlSeconds).toBe(3600);
  });

  it('rejects non-HTTPS origins and decorated origins', () => {
    expect(() => parse({ AUTOMATION_WEBHOOK_ALLOWED_ORIGINS: 'http://n8n.example.com' })).toThrow(
      /https/,
    );
    expect(() =>
      parse({ AUTOMATION_WEBHOOK_ALLOWED_ORIGINS: 'https://user:pass@n8n.example.com' }),
    ).toThrow(/credentials/);
    expect(() =>
      parse({ AUTOMATION_WEBHOOK_ALLOWED_ORIGINS: 'https://n8n.example.com/hook' }),
    ).toThrow(/path/);
    expect(() => parse({ AUTOMATION_WEBHOOK_ALLOWED_ORIGINS: 'not a url' })).toThrow(/Invalid/);
  });

  it('rejects a malformed keyring', () => {
    const shortKey = Buffer.alloc(16, 1).toString('base64');
    expect(() => parse({ AUTOMATION_WEBHOOK_KEYS: 'no-separator' })).toThrow(/keyId:base64/);
    expect(() => parse({ AUTOMATION_WEBHOOK_KEYS: `primary:${shortKey}` })).toThrow(/32 bytes/);
    expect(() =>
      parse({
        AUTOMATION_WEBHOOK_KEYS: `a:${VALID_KEY},a:${Buffer.alloc(32, 2).toString('base64')}`,
      }),
    ).toThrow(/Duplicate/);
    expect(() => parse({ AUTOMATION_WEBHOOK_KEYS: 'primary:not-base64!!' })).toThrow(/base64/);
    expect(() =>
      parse({
        AUTOMATION_WEBHOOK_KEYS: `primary:${VALID_KEY}`,
        AUTOMATION_WEBHOOK_ACTIVE_KEY: 'other',
      }),
    ).toThrow(/AUTOMATION_WEBHOOK_ACTIVE_KEY/);
    expect(() =>
      parse({ AUTOMATION_WEBHOOK_KEYS: undefined, AUTOMATION_WEBHOOK_ACTIVE_KEY: 'primary' }),
    ).toThrow(/AUTOMATION_WEBHOOK_KEYS is empty/);
  });
});
