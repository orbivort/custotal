// Unit tests for the webhook delivery backing store. Prisma, the secret box and
// the outbound transport are mocked; retry classification, signing input and
// status transitions are exercised for real. No network access.
import type { Mock } from 'vitest';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { sendWebhook, decryptMock } = vi.hoisted(() => ({
  sendWebhook: vi.fn(),
  decryptMock: vi.fn(),
}));

vi.mock('../../../src/db.ts', () => ({
  prisma: {
    $queryRaw: vi.fn(),
    $transaction: vi.fn(),
    automationDelivery: { findUnique: vi.fn(), update: vi.fn() },
    automationWebhook: { update: vi.fn() },
  },
}));

vi.mock('../../../src/config.ts', () => ({
  env: {
    automation: {
      webhooksEnabled: true,
      webhookAllowedOrigins: ['https://hooks.example.com'],
      webhookAllowedCidrs: [],
      webhookKeys: [{ id: 'primary', key: Buffer.alloc(32, 3) }],
      webhookActiveKeyId: 'primary',
    },
  },
}));

vi.mock('../../../src/lib/webhook-transport.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../src/lib/webhook-transport.ts')>();
  return { ...actual, sendWebhook };
});

vi.mock('../../../src/lib/secret-box.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../src/lib/secret-box.ts')>();
  class SecretBoxStub {
    decrypt(payload: string, aad: string): string {
      return decryptMock(payload, aad);
    }
  }
  return { ...actual, SecretBox: SecretBoxStub };
});

import { prisma } from '../../../src/db.ts';
import {
  MAX_DELIVERY_ATTEMPTS,
  processDeliveryBatch,
  retryDelayMs,
  webhookFieldAad,
} from '../../../src/services/webhook-delivery-service.ts';
import { SecretBoxError } from '../../../src/lib/secret-box.ts';
import { WebhookTransportError } from '../../../src/lib/webhook-transport.ts';
import { signingKeyId, verifyWebhookSignature } from '../../../src/lib/webhook-signature.ts';

const db = prisma as unknown as {
  $queryRaw: Mock;
  $transaction: Mock;
  automationDelivery: { findUnique: Mock; update: Mock };
  automationWebhook: { update: Mock };
};

const WEBHOOK_URL = 'https://hooks.example.com/hook';
const SIGNING_SECRET = 'whsec_test-secret';

function deliveryRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'd1',
    webhookId: 'w1',
    attempts: 1,
    status: 'pending',
    lastStatusCode: null,
    leaseUntil: new Date('2026-01-15T09:59:00.000Z'),
    webhook: {
      id: 'w1',
      status: 'active',
      urlCiphertext: 'enc-url',
      signingSecretCiphertext: 'enc-secret',
    },
    event: { id: 'evt-1', type: 'account.created', body: '{"id":"evt-1"}' },
    ...overrides,
  };
}

/**
 * Wires the prisma double so the first findUnique (with include) returns the
 * delivery and later ones (select status only) return the given final status.
 */
function arrange(row: ReturnType<typeof deliveryRow> | null, finalStatus: string): void {
  db.$queryRaw.mockResolvedValue([{ id: row?.id ?? 'd-gone' }]);
  db.automationDelivery.findUnique.mockImplementation((args: { include?: unknown }) =>
    args.include ? Promise.resolve(row) : Promise.resolve({ status: finalStatus }),
  );
  db.automationDelivery.update.mockResolvedValue({});
  db.automationWebhook.update.mockResolvedValue({});
  db.$transaction.mockImplementation(async (input: unknown) => input);
}

beforeEach(() => {
  vi.clearAllMocks();
  decryptMock.mockImplementation((_payload: string, aad: string) =>
    aad.endsWith(':url') ? WEBHOOK_URL : SIGNING_SECRET,
  );
});

describe('helpers', () => {
  it('binds encrypted fields to their webhook row and field', () => {
    expect(webhookFieldAad('w1', 'url')).toBe('automationWebhook:w1:url');
    expect(webhookFieldAad('w1', 'secret')).toBe('automationWebhook:w1:secret');
  });

  it('grows the retry delay exponentially within the jitter bounds', () => {
    expect(retryDelayMs(1, () => 0)).toBe(48_000);
    expect(retryDelayMs(1, () => 1)).toBe(72_000);
    expect(retryDelayMs(2, () => 0.5)).toBe(120_000);
    expect(retryDelayMs(7, () => 0.5)).toBe(Math.round(60_000 * 64));
  });

  it('caps the base delay at six hours, with jitter still applied', () => {
    // random = 0.5 → jitter factor 1.0, so the result equals the capped base.
    expect(retryDelayMs(10, () => 0.5)).toBe(6 * 60 * 60_000);
    // The cap bounds the base, not the jittered result.
    expect(retryDelayMs(10, () => 0)).toBe(Math.round(6 * 60 * 60_000 * 0.8));
    expect(retryDelayMs(10, () => 1)).toBe(Math.round(6 * 60 * 60_000 * 1.2));
  });
});

describe('claimDueDeliveries', () => {
  it('returns the claimed delivery ids', async () => {
    db.$queryRaw.mockResolvedValue([{ id: 'd1' }, { id: 'd2' }]);
    const { claimDueDeliveries } =
      await import('../../../src/services/webhook-delivery-service.ts');
    await expect(claimDueDeliveries()).resolves.toEqual(['d1', 'd2']);
    await expect(claimDueDeliveries(3)).resolves.toEqual(['d1', 'd2']);
    expect(db.$queryRaw).toHaveBeenCalledTimes(2);
  });
});

describe('processDeliveryBatch', () => {
  it('is a no-op when webhooks are disabled', async () => {
    const { env } = await import('../../../src/config.ts');
    const automation = (env.automation as { webhooksEnabled: boolean }) ?? {};
    automation.webhooksEnabled = false;
    try {
      const result = await processDeliveryBatch();
      expect(result).toEqual({ claimed: 0, delivered: 0, dead: 0 });
      expect(db.$queryRaw).not.toHaveBeenCalled();
    } finally {
      automation.webhooksEnabled = true;
    }
  });

  it('marks a 2xx response as delivered and stamps the webhook', async () => {
    arrange(deliveryRow(), 'delivered');
    sendWebhook.mockResolvedValue({ statusCode: 204 });

    const result = await processDeliveryBatch({
      sender: async (payload) => {
        expect(payload.url).toBe(WEBHOOK_URL);
        expect(payload.body).toBe('{"id":"evt-1"}');
        return { statusCode: 204 };
      },
    });

    expect(result).toEqual({ claimed: 1, delivered: 1, dead: 0 });
    expect(db.$transaction).toHaveBeenCalledTimes(1);
    expect(db.automationDelivery.update).toHaveBeenCalledWith({
      where: { id: 'd1' },
      data: expect.objectContaining({
        status: 'delivered',
        lastStatusCode: 204,
        lastErrorCode: null,
      }),
    });
    expect(db.automationWebhook.update).toHaveBeenCalledWith({
      where: { id: 'w1' },
      data: { lastDeliveryAt: expect.any(Date) },
    });
  });

  it('sends the documented signature headers over the decrypted url', async () => {
    arrange(deliveryRow(), 'delivered');
    let capturedHeaders: Record<string, string> | undefined;
    await processDeliveryBatch({
      sender: async (payload) => {
        capturedHeaders = payload.headers;
        return { statusCode: 200 };
      },
    });
    expect(capturedHeaders).toBeDefined();
    expect(capturedHeaders!['X-Custotal-Event-Id']).toBe('evt-1');
    expect(capturedHeaders!['X-Custotal-Event-Type']).toBe('account.created');
    expect(capturedHeaders!['X-Custotal-Key-Id']).toBe(signingKeyId(SIGNING_SECRET));
    const verified = verifyWebhookSignature({
      eventId: 'evt-1',
      timestamp: capturedHeaders!['X-Custotal-Timestamp'],
      body: '{"id":"evt-1"}',
      secret: SIGNING_SECRET,
      signatureHeader: capturedHeaders!['X-Custotal-Signature'],
    });
    expect(verified).toBe(true);
  });

  it('requeues retryable HTTP statuses with a future next attempt', async () => {
    arrange(deliveryRow({ attempts: 2 }), 'pending');
    sendWebhook.mockResolvedValue({ statusCode: 429 });

    const result = await processDeliveryBatch({ sender: async () => ({ statusCode: 429 }) });

    expect(result).toEqual({ claimed: 1, delivered: 0, dead: 0 });
    const update = db.automationDelivery.update.mock.lastCall![0];
    expect(update.data).toMatchObject({
      status: 'pending',
      lastStatusCode: 429,
      lastErrorCode: 'http_retryable',
      leaseUntil: null,
    });
    expect((update.data.nextAttemptAt as Date).getTime()).toBeGreaterThan(Date.now());
  });

  it('dead-letters a retryable status once attempts are exhausted', async () => {
    arrange(deliveryRow({ attempts: MAX_DELIVERY_ATTEMPTS }), 'dead');
    await processDeliveryBatch({ sender: async () => ({ statusCode: 503 }) });

    const update = db.automationDelivery.update.mock.lastCall![0];
    expect(update.data).toMatchObject({ status: 'dead', lastErrorCode: 'http_retryable' });
  });

  it('dead-letters permanent HTTP statuses, labelling redirects', async () => {
    arrange(deliveryRow(), 'dead');
    await processDeliveryBatch({ sender: async () => ({ statusCode: 302 }) });
    expect(db.automationDelivery.update.mock.lastCall![0].data).toMatchObject({
      status: 'dead',
      lastStatusCode: 302,
      lastErrorCode: 'redirect',
    });

    db.automationDelivery.update.mockClear();
    arrange(deliveryRow(), 'dead');
    await processDeliveryBatch({ sender: async () => ({ statusCode: 400 }) });
    expect(db.automationDelivery.update.mock.lastCall![0].data).toMatchObject({
      status: 'dead',
      lastErrorCode: 'http_permanent',
    });
  });

  it('retries retryable transport errors and dead-letters permanent ones', async () => {
    arrange(deliveryRow(), 'pending');
    await processDeliveryBatch({
      sender: async () => {
        throw new WebhookTransportError('dns_lookup_failed', true);
      },
    });
    expect(db.automationDelivery.update.mock.lastCall![0].data).toMatchObject({
      status: 'pending',
      lastErrorCode: 'dns_lookup_failed',
    });

    db.automationDelivery.update.mockClear();
    arrange(deliveryRow(), 'dead');
    await processDeliveryBatch({
      sender: async () => {
        throw new WebhookTransportError('tls_failed', false);
      },
    });
    expect(db.automationDelivery.update.mock.lastCall![0].data).toMatchObject({
      status: 'dead',
      lastErrorCode: 'tls_failed',
    });
  });

  it('retries unexpected sender failures as send_failed', async () => {
    arrange(deliveryRow(), 'pending');
    await processDeliveryBatch({
      sender: async () => {
        throw new Error('boom');
      },
    });
    expect(db.automationDelivery.update.mock.lastCall![0].data).toMatchObject({
      status: 'pending',
      lastErrorCode: 'send_failed',
    });
  });

  it('dead-letters deliveries whose secrets cannot be decrypted', async () => {
    arrange(deliveryRow(), 'dead');
    decryptMock.mockImplementation(() => {
      throw new SecretBoxError();
    });
    await processDeliveryBatch({ sender: async () => ({ statusCode: 200 }) });
    expect(db.automationDelivery.update.mock.lastCall![0].data).toMatchObject({
      status: 'dead',
      lastErrorCode: 'decrypt_failed',
    });

    decryptMock.mockImplementation(() => {
      throw new Error('keyring misconfigured');
    });
    db.automationDelivery.update.mockClear();
    arrange(deliveryRow(), 'dead');
    await processDeliveryBatch({ sender: async () => ({ statusCode: 200 }) });
    expect(db.automationDelivery.update.mock.lastCall![0].data).toMatchObject({
      status: 'dead',
      lastErrorCode: 'secret_error',
    });
  });

  it('parks deliveries for inactive webhooks without spending an attempt', async () => {
    arrange(
      deliveryRow({
        webhook: {
          id: 'w1',
          status: 'paused',
          urlCiphertext: 'enc-url',
          signingSecretCiphertext: 'enc-secret',
        },
      }),
      'pending',
    );
    const sender = vi.fn(async () => ({ statusCode: 200 }));
    await processDeliveryBatch({ sender });

    expect(sender).not.toHaveBeenCalled();
    const update = db.automationDelivery.update.mock.lastCall![0];
    expect(update.data).toMatchObject({
      status: 'pending',
      attempts: { decrement: 1 },
    });
    expect((update.data.nextAttemptAt as Date).getTime()).toBeGreaterThan(Date.now());
  });

  it('skips claimed rows that vanished and reports final statuses', async () => {
    db.$queryRaw.mockResolvedValue([{ id: 'd-gone' }]);
    db.automationDelivery.findUnique.mockResolvedValue(null);
    const result = await processDeliveryBatch({ sender: async () => ({ statusCode: 200 }) });
    expect(result).toEqual({ claimed: 1, delivered: 0, dead: 0 });
    expect(db.automationDelivery.update).not.toHaveBeenCalled();
  });

  it('uses the default transport wired to the operator policy', async () => {
    arrange(deliveryRow(), 'delivered');
    sendWebhook.mockResolvedValue({ statusCode: 200 });
    const result = await processDeliveryBatch();
    expect(result.delivered).toBe(1);
    expect(sendWebhook).toHaveBeenCalledWith(
      expect.objectContaining({
        url: WEBHOOK_URL,
        body: '{"id":"evt-1"}',
        policy: {
          allowedOrigins: ['https://hooks.example.com'],
          allowedCidrs: [],
        },
      }),
    );
  });
});
