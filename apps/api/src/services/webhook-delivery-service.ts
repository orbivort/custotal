// Webhook delivery worker backing store. Claims use row locks and a lease, so a
// crashed sender is retried after the lease expires and concurrent workers never
// claim the same attempt.
import type {
  AutomationDelivery,
  AutomationEvent,
  AutomationWebhook,
} from '../generated/prisma/client.ts';
import { env } from '../config.ts';
import { prisma } from '../db.ts';
import { SecretBox, SecretBoxError } from '../lib/secret-box.ts';
import { sendWebhook, WebhookTransportError } from '../lib/webhook-transport.ts';
import { signWebhook, signingKeyId } from '../lib/webhook-signature.ts';

export const MAX_DELIVERY_ATTEMPTS = 8;
const MAX_BACKOFF_MS = 6 * 60 * 60_000;

export function webhookFieldAad(webhookId: string, field: 'url' | 'secret'): string {
  return `automationWebhook:${webhookId}:${field}`;
}

function secretBox(): SecretBox {
  const config = env.automation;
  if (!config.webhookActiveKeyId || config.webhookKeys.length === 0) {
    throw new SecretBoxError();
  }
  return new SecretBox({
    keys: config.webhookKeys,
    activeKeyId: config.webhookActiveKeyId,
  });
}

/** Exponential retry delay with +/-20% jitter, capped at six hours. */
export function retryDelayMs(attempt: number, random = Math.random): number {
  const base = Math.min(MAX_BACKOFF_MS, 60_000 * 2 ** Math.max(0, attempt - 1));
  const jitter = 0.8 + random() * 0.4;
  return Math.round(base * jitter);
}

function retryableStatus(status: number): boolean {
  return status === 408 || status === 425 || status === 429 || status >= 500;
}

export async function claimDueDeliveries(limit = 5): Promise<string[]> {
  const rows = await prisma.$queryRaw<Array<{ id: string }>>`
    WITH candidate AS (
      SELECT d.id
      FROM "AutomationDelivery" d
      JOIN "AutomationWebhook" w ON w.id = d."webhookId"
      WHERE d.status = 'pending'
        AND d."nextAttemptAt" <= now()
        AND w.status = 'active'
        AND (d."leaseUntil" IS NULL OR d."leaseUntil" < now())
      ORDER BY d."nextAttemptAt" ASC
      LIMIT ${limit}
      FOR UPDATE OF d SKIP LOCKED
    )
    UPDATE "AutomationDelivery" d
    SET "leaseUntil" = now() + interval '60 seconds',
        "attempts" = d."attempts" + 1,
        "lastAttemptAt" = now(),
        "updatedAt" = now()
    WHERE d.id IN (SELECT id FROM candidate)
    RETURNING d.id
  `;
  return rows.map((row) => row.id);
}

interface ClaimedDelivery extends AutomationDelivery {
  event: AutomationEvent;
  webhook: AutomationWebhook;
}

async function loadDelivery(id: string): Promise<ClaimedDelivery | null> {
  return prisma.automationDelivery.findUnique({
    where: { id },
    include: { event: true, webhook: true },
  });
}

async function finishDelivered(delivery: ClaimedDelivery, statusCode: number): Promise<void> {
  const now = new Date();
  await prisma.$transaction([
    prisma.automationDelivery.update({
      where: { id: delivery.id },
      data: {
        status: 'delivered',
        deliveredAt: now,
        leaseUntil: null,
        lastStatusCode: statusCode,
        lastErrorCode: null,
      },
    }),
    prisma.automationWebhook.update({
      where: { id: delivery.webhookId },
      data: { lastDeliveryAt: now },
    }),
  ]);
}

async function finishDead(
  delivery: ClaimedDelivery,
  input: { statusCode?: number; errorCode: string },
): Promise<void> {
  await prisma.automationDelivery.update({
    where: { id: delivery.id },
    data: {
      status: 'dead',
      leaseUntil: null,
      lastStatusCode: input.statusCode ?? delivery.lastStatusCode,
      lastErrorCode: input.errorCode,
    },
  });
}

async function finishRetry(
  delivery: ClaimedDelivery,
  input: { statusCode?: number; errorCode: string },
): Promise<void> {
  if (delivery.attempts >= MAX_DELIVERY_ATTEMPTS) {
    await prisma.automationDelivery.update({
      where: { id: delivery.id },
      data: {
        status: 'dead',
        leaseUntil: null,
        lastStatusCode: input.statusCode ?? delivery.lastStatusCode,
        lastErrorCode: input.errorCode,
      },
    });
    return;
  }
  await prisma.automationDelivery.update({
    where: { id: delivery.id },
    data: {
      status: 'pending',
      leaseUntil: null,
      nextAttemptAt: new Date(Date.now() + retryDelayMs(delivery.attempts)),
      lastStatusCode: input.statusCode ?? delivery.lastStatusCode,
      lastErrorCode: input.errorCode,
    },
  });
}

export type WebhookSender = (input: {
  url: string;
  body: string;
  headers: Record<string, string>;
}) => Promise<{ statusCode: number }>;

async function deliverOne(delivery: ClaimedDelivery, sender: WebhookSender): Promise<void> {
  if (delivery.webhook.status !== 'active') {
    await prisma.automationDelivery.update({
      where: { id: delivery.id },
      data: {
        status: 'pending',
        leaseUntil: null,
        attempts: { decrement: 1 },
        nextAttemptAt: new Date(Date.now() + 30_000),
      },
    });
    return;
  }

  let url: string;
  let signingSecret: string;
  try {
    const box = secretBox();
    url = box.decrypt(delivery.webhook.urlCiphertext, webhookFieldAad(delivery.webhook.id, 'url'));
    signingSecret = box.decrypt(
      delivery.webhook.signingSecretCiphertext,
      webhookFieldAad(delivery.webhook.id, 'secret'),
    );
  } catch (error) {
    await finishDead(delivery, {
      errorCode: error instanceof SecretBoxError ? 'decrypt_failed' : 'secret_error',
    });
    return;
  }

  const timestamp = String(Math.floor(Date.now() / 1000));
  const signature = signWebhook({
    eventId: delivery.event.id,
    timestamp,
    body: delivery.event.body,
    secret: signingSecret,
  });
  const headers = {
    'X-Custotal-Event-Id': delivery.event.id,
    'X-Custotal-Event-Type': delivery.event.type,
    'X-Custotal-Timestamp': timestamp,
    'X-Custotal-Key-Id': signingKeyId(signingSecret),
    'X-Custotal-Signature': signature,
  };

  try {
    const response = await sender({ url, body: delivery.event.body, headers });
    if (response.statusCode >= 200 && response.statusCode < 300) {
      await finishDelivered(delivery, response.statusCode);
    } else if (retryableStatus(response.statusCode)) {
      await finishRetry(delivery, {
        statusCode: response.statusCode,
        errorCode: 'http_retryable',
      });
    } else {
      await finishDead(delivery, {
        statusCode: response.statusCode,
        errorCode:
          response.statusCode >= 300 && response.statusCode < 400 ? 'redirect' : 'http_permanent',
      });
    }
  } catch (error) {
    if (error instanceof WebhookTransportError) {
      if (error.retryable) {
        await finishRetry(delivery, { errorCode: error.code });
      } else {
        await finishDead(delivery, { errorCode: error.code });
      }
      return;
    }
    await finishRetry(delivery, { errorCode: 'send_failed' });
  }
}

/** Process one claimed batch. Sender injection keeps tests off the network. */
export async function processDeliveryBatch(input?: {
  limit?: number;
  sender?: WebhookSender;
}): Promise<{ claimed: number; delivered: number; dead: number }> {
  const config = env.automation;
  if (!config.webhooksEnabled) return { claimed: 0, delivered: 0, dead: 0 };
  const sender: WebhookSender =
    input?.sender ??
    ((payload) =>
      sendWebhook({
        ...payload,
        policy: {
          allowedOrigins: config.webhookAllowedOrigins,
          allowedCidrs: config.webhookAllowedCidrs,
        },
      }));
  const ids = await claimDueDeliveries(input?.limit ?? 5);
  let delivered = 0;
  let dead = 0;
  for (const id of ids) {
    const delivery = await loadDelivery(id);
    if (!delivery) continue;
    await deliverOne(delivery, sender);
    const finalRow = await prisma.automationDelivery.findUnique({
      where: { id },
      select: { status: true },
    });
    if (finalRow?.status === 'delivered') delivered += 1;
    if (finalRow?.status === 'dead') dead += 1;
  }
  return { claimed: ids.length, delivered, dead };
}
