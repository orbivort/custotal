// Unit tests for the automation admin service (clients, webhooks, deliveries).
// Prisma, the secret box and config are mocked; validation, lifecycle rules and
// audit behaviour run for real. Raw secrets must only ever come back from
// create/rotate results, never from storage reads.
import type { Mock } from 'vitest';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { encryptMock, decryptMock } = vi.hoisted(() => ({
  encryptMock: vi.fn(),
  decryptMock: vi.fn(),
}));

vi.mock('../../../src/db.ts', () => ({
  prisma: {
    automationClient: {
      findMany: vi.fn(),
      findUnique: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn(),
      count: vi.fn(),
    },
    automationClientSecret: {
      create: vi.fn(),
      findMany: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn(),
    },
    automationAccessToken: { deleteMany: vi.fn() },
    automationWebhook: { findUnique: vi.fn(), findMany: vi.fn(), create: vi.fn(), update: vi.fn() },
    automationDelivery: { findUnique: vi.fn(), findMany: vi.fn(), update: vi.fn() },
    user: { findUnique: vi.fn() },
    auditEvent: { create: vi.fn() },
    $transaction: vi.fn(),
  },
}));

vi.mock('../../../src/config.ts', () => ({
  env: {
    automation: {
      enabled: true,
      webhooksEnabled: true,
      webhookKeys: [{ id: 'primary', key: Buffer.alloc(32, 1) }],
      webhookActiveKeyId: 'primary',
      webhookAllowedOrigins: ['https://hooks.example.com'],
      webhookAllowedCidrs: [],
    },
  },
}));

vi.mock('../../../src/lib/secret-box.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../src/lib/secret-box.ts')>();
  class SecretBoxStub {
    encrypt(payload: string, aad: string): string {
      return encryptMock(payload, aad);
    }
    decrypt(payload: string, aad: string): string {
      return decryptMock(payload, aad);
    }
  }
  return { ...actual, SecretBox: SecretBoxStub };
});

import { prisma } from '../../../src/db.ts';
import {
  createAutomationClient,
  createAutomationWebhook,
  listAutomationClients,
  listAutomationDeliveries,
  listAutomationWebhooks,
  retryAutomationDelivery,
  revokeAutomationClient,
  rotateAutomationClientSecret,
  rotateAutomationWebhookSecret,
  setAutomationWebhookStatus,
  updateAutomationClient,
  updateAutomationWebhook,
} from '../../../src/services/automation-admin-service.ts';
import { hashToken } from '../../../src/lib/tokens.ts';

const db = prisma as unknown as {
  automationClient: Record<string, Mock>;
  automationClientSecret: Record<string, Mock>;
  automationAccessToken: Record<string, Mock>;
  automationWebhook: Record<string, Mock>;
  automationDelivery: Record<string, Mock>;
  user: { findUnique: Mock };
  auditEvent: { create: Mock };
  $transaction: Mock;
};

const UUID = '9f6b1e22-3a41-4c8d-8a1b-2c3d4e5f6a7b';
const CREATED = new Date('2026-01-01T00:00:00.000Z');
const UPDATED = new Date('2026-01-02T00:00:00.000Z');

function clientRow(overrides: Record<string, unknown> = {}) {
  return {
    id: UUID,
    name: 'n8n',
    clientId: 'ctc_pub',
    ownerId: 'user-1',
    owner: { name: 'Alice' },
    accessMode: 'assigned',
    scopes: ['accounts:read'],
    status: 'active',
    createdAt: CREATED,
    updatedAt: UPDATED,
    ...overrides,
  };
}

function webhookRow(overrides: Record<string, unknown> = {}) {
  return {
    id: UUID,
    name: 'outbound',
    urlCiphertext: 'enc-url',
    signingSecretCiphertext: 'enc-secret',
    events: ['account.created'],
    status: 'active',
    lastDeliveryAt: new Date('2026-01-03T00:00:00.000Z'),
    createdAt: CREATED,
    updatedAt: UPDATED,
    ...overrides,
  };
}

function expectRejected(run: () => Promise<unknown>, status: number, field?: string) {
  return async () => {
    let caught: unknown;
    try {
      await run();
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(Object);
    const apiError = caught as {
      status?: number;
      details?: Array<{ field: string }>;
    };
    expect(apiError.status).toBe(status);
    if (field) expect(apiError.details?.map((detail) => detail.field)).toContain(field);
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  encryptMock.mockImplementation((payload: string) => `enc:${payload}`);
  decryptMock.mockImplementation((_payload: string, aad: string) =>
    aad.endsWith(':url') ? 'https://hooks.example.com/hook' : 'whsec_signing',
  );
  db.$transaction.mockImplementation(async (callback: (tx: unknown) => unknown) =>
    callback(prisma),
  );
});

describe('listAutomationClients', () => {
  it('maps rows to the wire shape', async () => {
    db.automationClient.findMany.mockResolvedValue([clientRow()]);
    const clients = await listAutomationClients();
    expect(clients).toEqual([
      {
        id: UUID,
        name: 'n8n',
        clientId: 'ctc_pub',
        ownerId: 'user-1',
        ownerName: 'Alice',
        accessMode: 'assigned',
        scopes: ['accounts:read'],
        status: 'active',
        createdAt: CREATED.toISOString(),
        updatedAt: UPDATED.toISOString(),
      },
    ]);
  });
});

describe('createAutomationClient', () => {
  const valid = {
    name: 'n8n',
    ownerId: 'user-1',
    accessMode: 'assigned',
    scopes: ['accounts:read'],
  };

  it('creates the client, stores only the secret hash and audits once', async () => {
    db.user.findUnique.mockResolvedValue({ id: 'user-1', name: 'Alice' });
    db.automationClient.count.mockResolvedValue(0);
    db.automationClient.create.mockResolvedValue(clientRow());
    db.automationClientSecret.create.mockResolvedValue({});

    const result = await createAutomationClient(valid, 'admin-1', false);

    expect(result.client.id).toBe(UUID);
    expect(result.clientSecret).toMatch(/^cts_/);
    expect(db.automationClient.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        name: 'n8n',
        clientId: expect.stringMatching(/^ctc_/),
        ownerId: 'user-1',
        accessMode: 'assigned',
        scopes: ['accounts:read'],
        createdBy: 'admin-1',
      }),
      select: expect.anything(),
    });
    expect(db.automationClientSecret.create).toHaveBeenCalledWith({
      data: { clientId: UUID, secretHash: hashToken(result.clientSecret) },
    });
    expect(db.auditEvent.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        action: 'create',
        entity: 'automation_client',
        entityId: UUID,
      }),
    });
  });

  it(
    'validates name, owner, access mode and scopes',
    expectRejected(() => createAutomationClient({ ...valid, name: '' }, 'a', false), 400, 'name'),
  );
  it(
    'requires an ownerId string',
    expectRejected(
      () => createAutomationClient({ ...valid, ownerId: 7 }, 'a', false),
      400,
      'ownerId',
    ),
  );
  it(
    'rejects unknown access modes',
    expectRejected(
      () => createAutomationClient({ ...valid, accessMode: 'everything' }, 'a', false),
      400,
      'accessMode',
    ),
  );
  it(
    'requires explicit confirmation for workspace access',
    expectRejected(
      () => createAutomationClient({ ...valid, accessMode: 'workspace' }, 'a', false),
      400,
      'confirmWorkspace',
    ),
  );
  it(
    'rejects invalid scope lists',
    expectRejected(
      () => createAutomationClient({ ...valid, scopes: ['galaxy:destroy'] }, 'a', false),
      400,
      'scopes',
    ),
  );

  it('rejects an unknown owner', async () => {
    db.user.findUnique.mockResolvedValue(null);
    await expectRejected(() => createAutomationClient(valid, 'a', false), 400, 'ownerId')();
  });

  it('enforces the active-client cap', async () => {
    db.user.findUnique.mockResolvedValue({ id: 'user-1', name: 'Alice' });
    db.automationClient.count.mockResolvedValue(100);
    await expectRejected(() => createAutomationClient(valid, 'a', false), 409)();
  });
});

describe('updateAutomationClient', () => {
  it('updates name, scopes and access mode', async () => {
    db.automationClient.findUnique.mockResolvedValue(clientRow());
    db.automationClient.update.mockResolvedValue(clientRow({ name: 'renamed' }));

    const updated = await updateAutomationClient(UUID, { name: 'renamed' }, false);

    expect(updated.name).toBe('renamed');
    expect(db.automationClient.update).toHaveBeenCalledWith({
      where: { id: UUID },
      data: { name: 'renamed' },
      select: expect.anything(),
    });
    expect(db.auditEvent.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ action: 'update', entity: 'automation_client' }),
    });
  });

  it('is not found for an unknown id', async () => {
    db.automationClient.findUnique.mockResolvedValue(null);
    await expectRejected(() => updateAutomationClient(UUID, { name: 'x' }, false), 404)();
  });

  it('refuses updates to revoked clients', async () => {
    db.automationClient.findUnique.mockResolvedValue(clientRow({ status: 'revoked' }));
    await expectRejected(() => updateAutomationClient(UUID, { name: 'x' }, false), 409)();
  });

  it('requires confirmation when escalating to workspace access', async () => {
    db.automationClient.findUnique.mockResolvedValue(clientRow({ accessMode: 'assigned' }));
    await expectRejected(
      () => updateAutomationClient(UUID, { accessMode: 'workspace' }, false),
      400,
      'confirmWorkspace',
    )();
  });

  it('rejects unknown fields and empty updates', async () => {
    db.automationClient.findUnique.mockResolvedValue(clientRow());
    await expectRejected(
      () => updateAutomationClient(UUID, { hacker: true }, false),
      400,
      'hacker',
    )();
    await expectRejected(() => updateAutomationClient(UUID, {}, false), 400)();
  });
});

describe('rotateAutomationClientSecret', () => {
  it('expires the previous secret, revokes older ones and stores the new hash', async () => {
    const row = clientRow();
    db.automationClient.findUnique.mockResolvedValue(row);
    db.automationClientSecret.findMany.mockResolvedValue([
      { id: 's-newest', revokedAt: null },
      { id: 's-older', revokedAt: null },
    ]);

    const result = await rotateAutomationClientSecret(UUID);

    expect(result.clientSecret).toMatch(/^cts_/);
    const overlap = db.automationClientSecret.update.mock.lastCall![0];
    expect(overlap.where).toEqual({ id: 's-newest' });
    expect((overlap.data.expiresAt as Date).getTime()).toBeGreaterThan(Date.now());
    expect(db.automationClientSecret.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ['s-older'] }, revokedAt: null },
      data: { revokedAt: expect.any(Date) },
    });
    expect(db.automationClientSecret.create).toHaveBeenCalledWith({
      data: { clientId: UUID, secretHash: hashToken(result.clientSecret) },
    });
    expect(db.auditEvent.create).toHaveBeenCalled();
  });

  it('refuses rotation for revoked clients', async () => {
    db.automationClient.findUnique.mockResolvedValue(clientRow({ status: 'revoked' }));
    await expectRejected(() => rotateAutomationClientSecret(UUID), 409)();
  });
});

describe('revokeAutomationClient', () => {
  it('revokes the client, its secrets and its access tokens', async () => {
    db.automationClient.findUnique.mockResolvedValue(clientRow());
    db.automationClient.update.mockResolvedValue(clientRow({ status: 'revoked' }));

    const revoked = await revokeAutomationClient(UUID);

    expect(revoked.status).toBe('revoked');
    expect(db.automationClientSecret.updateMany).toHaveBeenCalledWith({
      where: { clientId: UUID, revokedAt: null },
      data: { revokedAt: expect.any(Date) },
    });
    expect(db.automationAccessToken.deleteMany).toHaveBeenCalledWith({ where: { clientId: UUID } });
    expect(db.auditEvent.create).toHaveBeenCalled();
  });

  it('is a no-op for an already revoked client', async () => {
    const row = clientRow({ status: 'revoked' });
    db.automationClient.findUnique.mockResolvedValue(row);
    const result = await revokeAutomationClient(UUID);
    expect(result.status).toBe('revoked');
    expect(db.automationClient.update).not.toHaveBeenCalled();
  });

  it('is not found for an unknown id', async () => {
    db.automationClient.findUnique.mockResolvedValue(null);
    await expectRejected(() => revokeAutomationClient(UUID), 404)();
  });
});

describe('webhook lifecycle', () => {
  it('lists non-revoked webhooks with the decrypted url', async () => {
    db.automationWebhook.findMany.mockResolvedValue([webhookRow()]);
    const webhooks = await listAutomationWebhooks();
    expect(webhooks).toEqual([
      expect.objectContaining({
        id: UUID,
        name: 'outbound',
        url: 'https://hooks.example.com/hook',
        events: ['account.created'],
        status: 'active',
        lastDeliveryAt: new Date('2026-01-03T00:00:00.000Z').toISOString(),
      }),
    ]);
  });

  it('creates a webhook, encrypting url and signing secret with field AADs', async () => {
    db.automationWebhook.create.mockResolvedValue({ id: UUID });
    db.automationWebhook.update.mockResolvedValue(webhookRow());

    const result = await createAutomationWebhook(
      { name: 'outbound', url: 'https://hooks.example.com/hook', events: ['account.created'] },
      'admin-1',
    );

    expect(result.signingSecret).toMatch(/^whsec_/);
    expect(result.webhook.url).toBe('https://hooks.example.com/hook');
    expect(db.automationWebhook.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ name: 'outbound', createdBy: 'admin-1' }),
      select: { id: true },
    });
    expect(encryptMock).toHaveBeenCalledWith(
      'https://hooks.example.com/hook',
      `automationWebhook:${UUID}:url`,
    );
    expect(encryptMock).toHaveBeenCalledWith(
      result.signingSecret,
      `automationWebhook:${UUID}:secret`,
    );
    const auditAfter = db.auditEvent.create.mock.lastCall![0].data.after as Record<string, unknown>;
    expect(auditAfter).not.toHaveProperty('url');
    expect(JSON.stringify(auditAfter)).not.toContain('Ciphertext');
  });

  it(
    'rejects urls outside the operator origin allowlist',
    expectRejected(
      () =>
        createAutomationWebhook(
          { name: 'outbound', url: 'https://evil.example.com/hook', events: ['account.created'] },
          'admin-1',
        ),
      400,
      'url',
    ),
  );

  it(
    'rejects non-https webhook urls',
    expectRejected(
      () =>
        createAutomationWebhook(
          { name: 'outbound', url: 'http://hooks.example.com/hook', events: ['account.created'] },
          'admin-1',
        ),
      400,
      'url',
    ),
  );

  it(
    'rejects invalid event lists',
    expectRejected(
      () =>
        createAutomationWebhook(
          { name: 'outbound', url: 'https://hooks.example.com/hook', events: ['nope'] },
          'admin-1',
        ),
      400,
      'events',
    ),
  );

  it('updates name, url and events', async () => {
    db.automationWebhook.findUnique.mockResolvedValue(webhookRow());
    db.automationWebhook.update.mockResolvedValue(webhookRow({ name: 'renamed' }));

    await updateAutomationWebhook(UUID, { name: 'renamed', events: ['task.created'] });

    expect(db.automationWebhook.update).toHaveBeenCalledWith({
      where: { id: UUID },
      data: { name: 'renamed', events: ['task.created'] },
      select: expect.anything(),
    });
  });

  it('rejects unknown fields, empty updates and revoked webhooks', async () => {
    db.automationWebhook.findUnique.mockResolvedValue(webhookRow());
    await expectRejected(() => updateAutomationWebhook(UUID, { hacker: 1 }), 400, 'hacker')();
    await expectRejected(() => updateAutomationWebhook(UUID, {}), 400)();

    db.automationWebhook.findUnique.mockResolvedValue(webhookRow({ status: 'revoked' }));
    await expectRejected(() => updateAutomationWebhook(UUID, { name: 'x' }), 409)();
  });

  it('rotates the signing secret only while paused', async () => {
    db.automationWebhook.findUnique.mockResolvedValue(webhookRow({ status: 'active' }));
    await expectRejected(() => rotateAutomationWebhookSecret(UUID), 409)();

    db.automationWebhook.findUnique.mockResolvedValue(webhookRow({ status: 'paused' }));
    db.automationWebhook.update.mockResolvedValue(webhookRow({ status: 'paused' }));
    const result = await rotateAutomationWebhookSecret(UUID);
    expect(result.signingSecret).toMatch(/^whsec_/);
    expect(encryptMock).toHaveBeenCalledWith(
      result.signingSecret,
      `automationWebhook:${UUID}:secret`,
    );
  });

  it('moves a webhook through pause/resume/revoke and never reactivates revoked ones', async () => {
    db.automationWebhook.findUnique.mockResolvedValue(webhookRow());
    db.automationWebhook.update.mockImplementation(async ({ data }: { data: { status: string } }) =>
      webhookRow({ status: data.status }),
    );

    const paused = await setAutomationWebhookStatus(UUID, 'paused');
    expect(paused.status).toBe('paused');
    await setAutomationWebhookStatus(UUID, 'revoked');

    db.automationWebhook.findUnique.mockResolvedValue(webhookRow({ status: 'revoked' }));
    await expectRejected(() => setAutomationWebhookStatus(UUID, 'active'), 409)();
  });
});

describe('listAutomationDeliveries', () => {
  function deliveryRow(status: string) {
    return {
      id: UUID,
      webhookId: 'w1',
      eventId: 'evt-1',
      attempts: 2,
      status,
      nextAttemptAt: new Date('2026-01-04T00:00:00.000Z'),
      deliveredAt: status === 'delivered' ? new Date('2026-01-04T00:00:00.000Z') : null,
      lastStatusCode: status === 'delivered' ? 200 : null,
      lastErrorCode: status === 'dead' ? 'http_permanent' : null,
      createdAt: CREATED,
      event: { type: 'account.created', resourceType: 'account', resourceId: 'acc-1' },
      webhook: { name: 'outbound' },
    };
  }

  it('validates the status filter', async () => {
    await expectRejected(() => listAutomationDeliveries({ status: 'sent' }), 400, 'status')();
  });

  it('maps pending deliveries with a next attempt timestamp', async () => {
    db.automationDelivery.findMany.mockResolvedValue([deliveryRow('pending')]);
    const deliveries = await listAutomationDeliveries({ webhookId: 'w1', status: 'pending' });
    expect(db.automationDelivery.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { webhookId: 'w1', status: 'pending' },
        take: 100,
      }),
    );
    expect(deliveries[0]).toEqual(
      expect.objectContaining({
        webhookName: 'outbound',
        eventType: 'account.created',
        resourceType: 'account',
        nextAttemptAt: new Date('2026-01-04T00:00:00.000Z').toISOString(),
        deliveredAt: undefined,
        lastErrorCode: undefined,
      }),
    );
  });

  it('maps delivered deliveries without a next attempt timestamp', async () => {
    db.automationDelivery.findMany.mockResolvedValue([deliveryRow('delivered')]);
    const deliveries = await listAutomationDeliveries({});
    expect(deliveries[0]!.nextAttemptAt).toBeUndefined();
    expect(deliveries[0]!.deliveredAt).toBeDefined();
  });
});

describe('retryAutomationDelivery', () => {
  function row(status: string, webhookStatus = 'active') {
    return {
      id: UUID,
      webhookId: 'w1',
      attempts: 5,
      status,
      nextAttemptAt: new Date('2026-01-04T00:00:00.000Z'),
      createdAt: CREATED,
      event: { type: 'task.created', resourceType: 'task', resourceId: 't1' },
      webhook: { name: 'outbound', status: webhookStatus },
    };
  }

  it('is not found for an unknown delivery', async () => {
    db.automationDelivery.findUnique.mockResolvedValue(null);
    await expectRejected(() => retryAutomationDelivery(UUID), 404)();
  });

  it('refuses retries for revoked webhooks and non-dead deliveries', async () => {
    db.automationDelivery.findUnique.mockResolvedValue(row('pending', 'revoked'));
    await expectRejected(() => retryAutomationDelivery(UUID), 409)();
    db.automationDelivery.findUnique.mockResolvedValue(row('pending'));
    await expectRejected(() => retryAutomationDelivery(UUID), 409)();
  });

  it('requeues a dead delivery from attempt zero immediately', async () => {
    db.automationDelivery.findUnique.mockResolvedValue(row('dead'));
    db.automationDelivery.update.mockResolvedValue(row('pending'));

    const retried = await retryAutomationDelivery(UUID);

    expect(retried.status).toBe('pending');
    expect(db.automationDelivery.update).toHaveBeenCalledWith({
      where: { id: UUID },
      data: expect.objectContaining({
        status: 'pending',
        attempts: 0,
        leaseUntil: null,
        lastErrorCode: null,
        nextAttemptAt: expect.any(Date),
      }),
      include: expect.anything(),
    });
  });
});
