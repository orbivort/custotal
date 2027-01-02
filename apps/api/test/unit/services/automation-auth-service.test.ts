// Unit tests for the automation M2M authentication service: client-secret
// authentication, OAuth token issuance and opaque bearer validation. Prisma and
// the token TTL config are mocked; hashing and comparisons run for real.
import type { Mock } from 'vitest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../../src/db.ts', () => ({
  prisma: {
    automationClientSecret: { findUnique: vi.fn() },
    automationAccessToken: { findUnique: vi.fn(), create: vi.fn(), updateMany: vi.fn() },
  },
}));

vi.mock('../../../src/config.ts', () => ({
  env: { automation: { tokenTtlSeconds: 900 } },
}));

import { prisma } from '../../../src/db.ts';
import {
  ACCESS_TOKEN_PREFIX,
  OAuthError,
  authenticateAutomationBearer,
  generateAccessToken,
  generateClientId,
  generateClientSecret,
  generateSigningSecret,
  issueAccessToken,
} from '../../../src/services/automation-auth-service.ts';
import { hashToken } from '../../../src/lib/tokens.ts';

const db = prisma as unknown as {
  automationClientSecret: { findUnique: Mock };
  automationAccessToken: {
    findUnique: Mock;
    create: Mock;
    updateMany: Mock;
  };
};

const SECRET_HASH = hashToken('cts_valid');
const CLIENT = {
  id: 'client-row-1',
  clientId: 'ctc_public',
  name: 'n8n',
  ownerId: 'user-1',
  owner: { id: 'user-1', name: 'Alice' },
  accessMode: 'assigned',
  scopes: ['accounts:read', 'accounts:write'],
  status: 'active',
};

function secretRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'secret-1',
    secretHash: SECRET_HASH,
    revokedAt: null,
    expiresAt: null,
    client: { ...CLIENT },
    ...overrides,
  };
}

const NOW = new Date('2026-01-15T10:00:00.000Z');

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
});

afterEach(() => {
  vi.useRealTimers();
});

async function expectOAuthError(run: () => Promise<unknown>, status: number, code: string) {
  let caught: unknown;
  try {
    await run();
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeInstanceOf(OAuthError);
  expect((caught as OAuthError).status).toBe(status);
  expect((caught as OAuthError).code).toBe(code);
}

describe('token generators', () => {
  it('uses the documented prefixes and unpredicatable bodies', () => {
    expect(generateClientId()).toMatch(/^ctc_/);
    expect(generateClientSecret()).toMatch(/^cts_/);
    expect(generateAccessToken()).toMatch(new RegExp(`^${ACCESS_TOKEN_PREFIX}`));
    expect(generateSigningSecret()).toMatch(/^whsec_/);
    expect(generateAccessToken()).not.toBe(generateAccessToken());
  });
});

describe('issueAccessToken', () => {
  it('issues a bearer token for valid client credentials', async () => {
    db.automationClientSecret.findUnique.mockResolvedValue(secretRow());
    const issued = await issueAccessToken({ clientId: 'ctc_public', clientSecret: 'cts_valid' });

    expect(issued.tokenType).toBe('Bearer');
    expect(issued.accessToken).toMatch(/^cta_/);
    expect(issued.expiresIn).toBe(900);
    // Without an explicit scope request, all approved scopes are granted.
    expect(issued.scope).toBe('accounts:read accounts:write');
    expect(db.automationAccessToken.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        tokenHash: hashToken(issued.accessToken),
        clientId: 'client-row-1',
        scopes: ['accounts:read', 'accounts:write'],
        expiresAt: new Date(NOW.getTime() + 900_000),
      }),
    });
  });

  it('rejects unknown client secrets as invalid_client', async () => {
    db.automationClientSecret.findUnique.mockResolvedValue(null);
    await expectOAuthError(
      () => issueAccessToken({ clientId: 'ctc_public', clientSecret: 'cts_wrong' }),
      401,
      'invalid_client',
    );
  });

  it('rejects revoked or expired client secrets', async () => {
    db.automationClientSecret.findUnique.mockResolvedValue(secretRow({ revokedAt: NOW }));
    await expectOAuthError(
      () => issueAccessToken({ clientId: 'ctc_public', clientSecret: 'cts_valid' }),
      401,
      'invalid_client',
    );

    db.automationClientSecret.findUnique.mockResolvedValue(
      secretRow({ expiresAt: new Date(NOW.getTime() - 1000) }),
    );
    await expectOAuthError(
      () => issueAccessToken({ clientId: 'ctc_public', clientSecret: 'cts_valid' }),
      401,
      'invalid_client',
    );
  });

  it('rejects credentials for a revoked client', async () => {
    db.automationClientSecret.findUnique.mockResolvedValue(
      secretRow({ client: { ...CLIENT, status: 'revoked' } }),
    );
    await expectOAuthError(
      () => issueAccessToken({ clientId: 'ctc_public', clientSecret: 'cts_valid' }),
      401,
      'invalid_client',
    );
  });

  it('rejects a mismatched public client id even when the secret hash matches', async () => {
    db.automationClientSecret.findUnique.mockResolvedValue(secretRow());
    await expectOAuthError(
      () => issueAccessToken({ clientId: 'ctc_other', clientSecret: 'cts_valid' }),
      401,
      'invalid_client',
    );
  });

  it('rejects missing or oversized credentials without touching the database', async () => {
    await expectOAuthError(
      () => issueAccessToken({ clientId: '', clientSecret: 'x' }),
      401,
      'invalid_client',
    );
    await expectOAuthError(
      () => issueAccessToken({ clientId: 'ctc_public', clientSecret: 's'.repeat(501) }),
      401,
      'invalid_client',
    );
    expect(db.automationClientSecret.findUnique).not.toHaveBeenCalled();
  });

  it('grants exactly the requested subset of approved scopes', async () => {
    db.automationClientSecret.findUnique.mockResolvedValue(secretRow());
    const issued = await issueAccessToken({
      clientId: 'ctc_public',
      clientSecret: 'cts_valid',
      scope: 'accounts:write accounts:read',
    });
    expect(issued.scope).toBe('accounts:write accounts:read');
  });

  it('de-duplicates repeated scopes in the request', async () => {
    db.automationClientSecret.findUnique.mockResolvedValue(secretRow());
    const issued = await issueAccessToken({
      clientId: 'ctc_public',
      clientSecret: 'cts_valid',
      scope: 'accounts:read accounts:read',
    });
    expect(issued.scope).toBe('accounts:read');
  });

  it('rejects unknown scope names and scopes outside the approval', async () => {
    db.automationClientSecret.findUnique.mockResolvedValue(secretRow());
    await expectOAuthError(
      () =>
        issueAccessToken({
          clientId: 'ctc_public',
          clientSecret: 'cts_valid',
          scope: 'galaxy:destroy',
        }),
      400,
      'invalid_scope',
    );
    await expectOAuthError(
      () =>
        issueAccessToken({
          clientId: 'ctc_public',
          clientSecret: 'cts_valid',
          scope: 'contacts:read',
        }),
      400,
      'invalid_scope',
    );
  });

  it('rejects issuance when the client has no approved scopes at all', async () => {
    db.automationClientSecret.findUnique.mockResolvedValue(
      secretRow({ client: { ...CLIENT, scopes: [] } }),
    );
    await expectOAuthError(
      () => issueAccessToken({ clientId: 'ctc_public', clientSecret: 'cts_valid' }),
      400,
      'invalid_scope',
    );
  });
});

describe('authenticateAutomationBearer', () => {
  const bearerRow = (overrides: Record<string, unknown> = {}) => ({
    id: 'token-row-1',
    tokenHash: hashToken('cta_good'),
    scopes: ['accounts:read'],
    expiresAt: new Date(NOW.getTime() + 60_000),
    lastUsedAt: null,
    client: { ...CLIENT },
    ...overrides,
  });

  it(' authenticates a live token into a scoped principal', async () => {
    db.automationAccessToken.findUnique.mockResolvedValue(bearerRow());
    const principal = await authenticateAutomationBearer('cta_good');

    expect(principal).not.toBeNull();
    expect(principal!.tokenId).toBe('token-row-1');
    expect(principal!.publicClientId).toBe('ctc_public');
    expect(principal!.ownerId).toBe('user-1');
    expect(principal!.ownerName).toBe('Alice');
    expect(principal!.accessMode).toBe('assigned');
    expect(principal!.scopes).toEqual(['accounts:read']);
    expect(principal!.policyUser).toEqual({
      id: 'user-1',
      name: 'Alice',
      email: '',
      role: 'rep',
      authMethod: 'local',
    });
  });

  it('rejects tokens without the access-token prefix or oversized strings', async () => {
    expect(await authenticateAutomationBearer('session-token')).toBeNull();
    expect(await authenticateAutomationBearer(`cta_${'x'.repeat(600)}`)).toBeNull();
    expect(db.automationAccessToken.findUnique).not.toHaveBeenCalled();
  });

  it('rejects unknown, expired and scope-less tokens', async () => {
    db.automationAccessToken.findUnique.mockResolvedValue(null);
    expect(await authenticateAutomationBearer('cta_unknown')).toBeNull();

    db.automationAccessToken.findUnique.mockResolvedValue(
      bearerRow({ expiresAt: new Date(NOW.getTime() - 1) }),
    );
    expect(await authenticateAutomationBearer('cta_good')).toBeNull();

    db.automationAccessToken.findUnique.mockResolvedValue(bearerRow({ scopes: [] }));
    expect(await authenticateAutomationBearer('cta_good')).toBeNull();
  });

  it('rejects tokens of a revoked client', async () => {
    db.automationAccessToken.findUnique.mockResolvedValue(
      bearerRow({ client: { ...CLIENT, status: 'revoked' } }),
    );
    expect(await authenticateAutomationBearer('cta_good')).toBeNull();
  });

  it('narrows token scopes to the scopes the client still holds', async () => {
    db.automationAccessToken.findUnique.mockResolvedValue(
      bearerRow({ scopes: ['accounts:read', 'contacts:read', 'bogus:scope'] }),
    );
    const principal = await authenticateAutomationBearer('cta_good');
    expect(principal!.scopes).toEqual(['accounts:read']);
  });

  it('returns null when none of the token scopes survive narrowing', async () => {
    db.automationAccessToken.findUnique.mockResolvedValue(bearerRow({ scopes: ['contacts:read'] }));
    expect(await authenticateAutomationBearer('cta_good')).toBeNull();
  });

  it('refreshes lastUsedAt only once per minute', async () => {
    db.automationAccessToken.findUnique.mockResolvedValue(bearerRow());
    await authenticateAutomationBearer('cta_good');
    expect(db.automationAccessToken.updateMany).toHaveBeenCalledWith({
      where: { id: 'token-row-1' },
      data: { lastUsedAt: NOW },
    });

    // A recently used token does not trigger another write.
    db.automationAccessToken.updateMany.mockClear();
    db.automationAccessToken.findUnique.mockResolvedValue(
      bearerRow({ lastUsedAt: new Date(NOW.getTime() - 30_000) }),
    );
    await authenticateAutomationBearer('cta_good');
    expect(db.automationAccessToken.updateMany).not.toHaveBeenCalled();

    // Older than the throttle window does.
    db.automationAccessToken.updateMany.mockClear();
    db.automationAccessToken.findUnique.mockResolvedValue(
      bearerRow({ lastUsedAt: new Date(NOW.getTime() - 61_000) }),
    );
    await authenticateAutomationBearer('cta_good');
    expect(db.automationAccessToken.updateMany).toHaveBeenCalledWith({
      where: { id: 'token-row-1' },
      data: { lastUsedAt: NOW },
    });
  });
});
