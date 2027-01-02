// Admin lifecycle for automation clients and webhook destinations. Every
// mutation is audited in the same transaction; raw secrets are returned once and
// never serialized from storage.
import type {
  AutomationAccessMode,
  AutomationClient,
  AutomationClientSecretResult,
  AutomationDelivery,
  AutomationEventType,
  AutomationScope,
  AutomationWebhook,
  AutomationWebhookSecretResult,
} from '@custotal/contracts/automation';
import { prisma } from '../db.ts';
import { env } from '../config.ts';
import { errors } from '../lib/errors.ts';
import { recordAudit } from '../lib/audit.ts';
import { SecretBox } from '../lib/secret-box.ts';
import { hashToken } from '../lib/tokens.ts';
import { validateWebhookTarget, WebhookTransportError } from '../lib/webhook-transport.ts';
import {
  generateClientId,
  generateClientSecret,
  generateSigningSecret,
} from './automation-auth-service.ts';
import { webhookFieldAad } from './webhook-delivery-service.ts';
import { parseAutomationEventTypes, parseAutomationScopes } from '@custotal/contracts/automation';
import type { Prisma } from '../generated/prisma/client.ts';

const CLIENT_SELECT = {
  id: true,
  name: true,
  clientId: true,
  ownerId: true,
  owner: { select: { name: true } },
  accessMode: true,
  scopes: true,
  status: true,
  createdAt: true,
  updatedAt: true,
} satisfies Prisma.AutomationClientSelect;

type ClientRow = Prisma.AutomationClientGetPayload<{ select: typeof CLIENT_SELECT }>;

function toClient(row: ClientRow): AutomationClient {
  return {
    id: row.id,
    name: row.name,
    clientId: row.clientId,
    ownerId: row.ownerId,
    ownerName: row.owner.name,
    accessMode: row.accessMode as AutomationAccessMode,
    scopes: row.scopes as AutomationScope[],
    status: row.status as AutomationClient['status'],
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function text(value: unknown, field: string, max: number): string {
  if (typeof value !== 'string' || value.trim().length === 0 || value.length > max) {
    throw errors.validation([{ field, message: `Must be 1-${max} characters.` }]);
  }
  return value.trim();
}

function secretBox(): SecretBox {
  const config = env.automation;
  if (!config.webhooksEnabled || !config.webhookActiveKeyId || config.webhookKeys.length === 0) {
    throw errors.badRequest(
      'automation_disabled',
      'Outbound webhooks are not configured on this instance.',
    );
  }
  return new SecretBox({
    keys: config.webhookKeys,
    activeKeyId: config.webhookActiveKeyId,
  });
}

export async function listAutomationClients(): Promise<AutomationClient[]> {
  const rows = await prisma.automationClient.findMany({
    select: CLIENT_SELECT,
    orderBy: { createdAt: 'desc' },
  });
  return rows.map(toClient);
}

export async function createAutomationClient(
  input: Record<string, unknown>,
  actorId: string,
  confirmWorkspace: boolean,
): Promise<AutomationClientSecretResult> {
  const name = text(input.name, 'name', 100);
  const ownerId = input.ownerId;
  if (typeof ownerId !== 'string') {
    throw errors.validation([{ field: 'ownerId', message: 'Owner is required.' }]);
  }
  const accessMode = input.accessMode;
  if (accessMode !== 'assigned' && accessMode !== 'workspace') {
    throw errors.validation([{ field: 'accessMode', message: 'Unknown access mode.' }]);
  }
  if (accessMode === 'workspace' && !confirmWorkspace) {
    throw errors.validation([
      { field: 'confirmWorkspace', message: 'Workspace access requires explicit confirmation.' },
    ]);
  }
  const scopes = parseAutomationScopes(input.scopes);
  if (!scopes) {
    throw errors.validation([{ field: 'scopes', message: 'Choose valid scopes.' }]);
  }
  const owner = await prisma.user.findUnique({
    where: { id: ownerId },
    select: { id: true, name: true },
  });
  if (!owner) throw errors.validation([{ field: 'ownerId', message: 'Owner not found.' }]);

  const count = await prisma.automationClient.count({ where: { status: 'active' } });
  if (count >= 100) {
    throw errors.conflict('The maximum number of active automation clients has been reached.');
  }

  const clientSecret = generateClientSecret();
  const clientId = generateClientId();
  const row = await prisma.$transaction(async (tx) => {
    const created = await tx.automationClient.create({
      data: {
        name,
        clientId,
        ownerId,
        accessMode,
        scopes,
        createdBy: actorId,
      },
      select: CLIENT_SELECT,
    });
    await tx.automationClientSecret.create({
      data: { clientId: created.id, secretHash: hashToken(clientSecret) },
    });
    await recordAudit(tx, {
      action: 'create',
      entity: 'automation_client',
      entityId: created.id,
      after: toClient(created),
    });
    return created;
  });
  return { client: toClient(row), clientSecret };
}

export async function updateAutomationClient(
  id: string,
  input: Record<string, unknown>,
  confirmWorkspace: boolean,
): Promise<AutomationClient> {
  const existing = await prisma.automationClient.findUnique({
    where: { id },
    select: CLIENT_SELECT,
  });
  if (!existing) throw errors.notFound('not_found', 'Automation client not found.');
  if (existing.status !== 'active') throw errors.conflict('Automation client is revoked.');

  const data: Prisma.AutomationClientUpdateInput = {};
  if (input.name !== undefined) data.name = text(input.name, 'name', 100);
  if (input.accessMode !== undefined) {
    if (input.accessMode !== 'assigned' && input.accessMode !== 'workspace') {
      throw errors.validation([{ field: 'accessMode', message: 'Unknown access mode.' }]);
    }
    if (
      input.accessMode === 'workspace' &&
      existing.accessMode !== 'workspace' &&
      !confirmWorkspace
    ) {
      throw errors.validation([
        { field: 'confirmWorkspace', message: 'Workspace access requires explicit confirmation.' },
      ]);
    }
    data.accessMode = input.accessMode;
  }
  if (input.scopes !== undefined) {
    const scopes = parseAutomationScopes(input.scopes);
    if (!scopes) throw errors.validation([{ field: 'scopes', message: 'Choose valid scopes.' }]);
    data.scopes = scopes;
  }
  const extra = Object.keys(input).filter((key) => !['name', 'accessMode', 'scopes'].includes(key));
  if (extra.length) {
    throw errors.validation(extra.map((field) => ({ field, message: 'Unknown field.' })));
  }
  if (Object.keys(data).length === 0) {
    throw errors.validation([{ field: 'body', message: 'No changes supplied.' }]);
  }

  const row = await prisma.$transaction(async (tx) => {
    const updated = await tx.automationClient.update({
      where: { id },
      data,
      select: CLIENT_SELECT,
    });
    await recordAudit(tx, {
      action: 'update',
      entity: 'automation_client',
      entityId: id,
      before: toClient(existing),
      after: toClient(updated),
    });
    return updated;
  });
  return toClient(row);
}

export async function rotateAutomationClientSecret(
  id: string,
): Promise<AutomationClientSecretResult> {
  const existing = await prisma.automationClient.findUnique({
    where: { id },
    select: CLIENT_SELECT,
  });
  if (!existing) throw errors.notFound('not_found', 'Automation client not found.');
  if (existing.status !== 'active') throw errors.conflict('Automation client is revoked.');

  const newSecret = generateClientSecret();
  const overlapUntil = new Date(Date.now() + 24 * 60 * 60_000);
  const row = await prisma.$transaction(async (tx) => {
    const secrets = await tx.automationClientSecret.findMany({
      where: { clientId: id, revokedAt: null },
      orderBy: { createdAt: 'desc' },
    });
    if (secrets[0]) {
      await tx.automationClientSecret.update({
        where: { id: secrets[0].id },
        data: { expiresAt: overlapUntil },
      });
    }
    if (secrets.length > 1) {
      await tx.automationClientSecret.updateMany({
        where: { id: { in: secrets.slice(1).map((secret) => secret.id) }, revokedAt: null },
        data: { revokedAt: new Date() },
      });
    }
    await tx.automationClientSecret.create({
      data: { clientId: id, secretHash: hashToken(newSecret) },
    });
    await recordAudit(tx, {
      action: 'update',
      entity: 'automation_client',
      entityId: id,
      before: toClient(existing),
      after: toClient(existing),
    });
    return existing;
  });
  return { client: toClient(row), clientSecret: newSecret };
}

export async function revokeAutomationClient(id: string): Promise<AutomationClient> {
  const existing = await prisma.automationClient.findUnique({
    where: { id },
    select: CLIENT_SELECT,
  });
  if (!existing) throw errors.notFound('not_found', 'Automation client not found.');
  if (existing.status === 'revoked') return toClient(existing);
  const row = await prisma.$transaction(async (tx) => {
    const updated = await tx.automationClient.update({
      where: { id },
      data: { status: 'revoked' },
      select: CLIENT_SELECT,
    });
    await tx.automationClientSecret.updateMany({
      where: { clientId: id, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    await tx.automationAccessToken.deleteMany({ where: { clientId: id } });
    await recordAudit(tx, {
      action: 'update',
      entity: 'automation_client',
      entityId: id,
      before: toClient(existing),
      after: toClient(updated),
    });
    return updated;
  });
  return toClient(row);
}

const WEBHOOK_SELECT = {
  id: true,
  name: true,
  urlCiphertext: true,
  signingSecretCiphertext: true,
  events: true,
  status: true,
  lastDeliveryAt: true,
  createdAt: true,
  updatedAt: true,
} satisfies Prisma.AutomationWebhookSelect;

type WebhookRow = Prisma.AutomationWebhookGetPayload<{ select: typeof WEBHOOK_SELECT }>;

function toWebhook(row: WebhookRow, url: string): AutomationWebhook {
  return {
    id: row.id,
    name: row.name,
    url,
    events: row.events as AutomationEventType[],
    status: row.status as AutomationWebhook['status'],
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    lastDeliveryAt: row.lastDeliveryAt?.toISOString(),
  };
}

/** Audit snapshots never include the decrypted URL or any ciphertext. */
function auditWebhook(row: WebhookRow): Record<string, unknown> {
  return {
    id: row.id,
    name: row.name,
    events: row.events,
    status: row.status,
    lastDeliveryAt: row.lastDeliveryAt?.toISOString() ?? null,
  };
}

function decryptWebhook(row: WebhookRow): AutomationWebhook {
  const box = secretBox();
  let url: string;
  try {
    url = box.decrypt(row.urlCiphertext, webhookFieldAad(row.id, 'url'));
  } catch {
    throw errors.internal('Webhook configuration could not be decrypted.');
  }
  return toWebhook(row, url);
}

function assertWebhookUrl(raw: unknown): string {
  if (typeof raw !== 'string') {
    throw errors.validation([{ field: 'url', message: 'A webhook URL is required.' }]);
  }
  try {
    validateWebhookTarget(raw, {
      allowedOrigins: env.automation.webhookAllowedOrigins,
      allowedCidrs: env.automation.webhookAllowedCidrs,
    });
  } catch (error) {
    const message =
      error instanceof WebhookTransportError && error.code === 'origin_not_allowed'
        ? 'Origin is not in the operator allowlist.'
        : 'URL must be an HTTPS webhook URL without credentials, query or fragment.';
    throw errors.validation([{ field: 'url', message }]);
  }
  return raw;
}

export async function listAutomationWebhooks(): Promise<AutomationWebhook[]> {
  if (!env.automation.webhooksEnabled) return [];
  const rows = await prisma.automationWebhook.findMany({
    where: { status: { not: 'revoked' } },
    select: WEBHOOK_SELECT,
    orderBy: { createdAt: 'desc' },
  });
  return rows.map(decryptWebhook);
}

export async function createAutomationWebhook(
  input: Record<string, unknown>,
  actorId: string,
): Promise<AutomationWebhookSecretResult> {
  const box = secretBox();
  const name = text(input.name, 'name', 100);
  const url = assertWebhookUrl(input.url);
  const events = parseAutomationEventTypes(input.events);
  if (!events) throw errors.validation([{ field: 'events', message: 'Choose valid events.' }]);
  const signingSecret = generateSigningSecret();

  const row = await prisma.$transaction(async (tx) => {
    const created = await tx.automationWebhook.create({
      data: {
        name,
        urlCiphertext: '',
        signingSecretCiphertext: '',
        events,
        createdBy: actorId,
      },
      select: { id: true },
    });
    const updated = await tx.automationWebhook.update({
      where: { id: created.id },
      data: {
        urlCiphertext: box.encrypt(url, webhookFieldAad(created.id, 'url')),
        signingSecretCiphertext: box.encrypt(signingSecret, webhookFieldAad(created.id, 'secret')),
      },
      select: WEBHOOK_SELECT,
    });
    await recordAudit(tx, {
      action: 'create',
      entity: 'automation_webhook',
      entityId: created.id,
      after: auditWebhook(updated),
    });
    return updated;
  });
  return { webhook: toWebhook(row, url), signingSecret };
}

export async function updateAutomationWebhook(
  id: string,
  input: Record<string, unknown>,
): Promise<AutomationWebhook> {
  const box = secretBox();
  const existing = await prisma.automationWebhook.findUnique({
    where: { id },
    select: WEBHOOK_SELECT,
  });
  if (!existing) throw errors.notFound('not_found', 'Webhook not found.');
  if (existing.status === 'revoked') throw errors.conflict('Webhook is revoked.');
  const extra = Object.keys(input).filter((key) => !['name', 'url', 'events'].includes(key));
  if (extra.length) {
    throw errors.validation(extra.map((field) => ({ field, message: 'Unknown field.' })));
  }
  const data: Prisma.AutomationWebhookUpdateInput = {};
  if (input.name !== undefined) data.name = text(input.name, 'name', 100);
  if (input.url !== undefined) {
    const url = assertWebhookUrl(input.url);
    data.urlCiphertext = box.encrypt(url, webhookFieldAad(id, 'url'));
  }
  if (input.events !== undefined) {
    const events = parseAutomationEventTypes(input.events);
    if (!events) throw errors.validation([{ field: 'events', message: 'Choose valid events.' }]);
    data.events = events;
  }
  if (Object.keys(data).length === 0) {
    throw errors.validation([{ field: 'body', message: 'No changes supplied.' }]);
  }
  const updated = await prisma.$transaction(async (tx) => {
    const row = await tx.automationWebhook.update({
      where: { id },
      data,
      select: WEBHOOK_SELECT,
    });
    await recordAudit(tx, {
      action: 'update',
      entity: 'automation_webhook',
      entityId: id,
      before: auditWebhook(existing),
      after: auditWebhook(row),
    });
    return row;
  });
  return decryptWebhook(updated);
}

export async function rotateAutomationWebhookSecret(
  id: string,
): Promise<AutomationWebhookSecretResult> {
  const box = secretBox();
  const existing = await prisma.automationWebhook.findUnique({
    where: { id },
    select: WEBHOOK_SELECT,
  });
  if (!existing) throw errors.notFound('not_found', 'Webhook not found.');
  if (existing.status !== 'paused') {
    throw errors.conflict('Pause the webhook before rotating its signing secret.');
  }
  const signingSecret = generateSigningSecret();
  const updated = await prisma.$transaction(async (tx) => {
    const row = await tx.automationWebhook.update({
      where: { id },
      data: {
        signingSecretCiphertext: box.encrypt(signingSecret, webhookFieldAad(id, 'secret')),
      },
      select: WEBHOOK_SELECT,
    });
    await recordAudit(tx, {
      action: 'update',
      entity: 'automation_webhook',
      entityId: id,
      before: auditWebhook(existing),
      after: auditWebhook(row),
    });
    return row;
  });
  return { webhook: decryptWebhook(updated), signingSecret };
}

export async function setAutomationWebhookStatus(
  id: string,
  status: 'active' | 'paused' | 'revoked',
): Promise<AutomationWebhook> {
  const existing = await prisma.automationWebhook.findUnique({
    where: { id },
    select: WEBHOOK_SELECT,
  });
  if (!existing) throw errors.notFound('not_found', 'Webhook not found.');
  if (existing.status === 'revoked' && status !== 'revoked') {
    throw errors.conflict('A revoked webhook cannot be reactivated.');
  }
  const updated = await prisma.$transaction(async (tx) => {
    const row = await tx.automationWebhook.update({
      where: { id },
      data: { status },
      select: WEBHOOK_SELECT,
    });
    await recordAudit(tx, {
      action: 'update',
      entity: 'automation_webhook',
      entityId: id,
      before: auditWebhook(existing),
      after: auditWebhook(row),
    });
    return row;
  });
  return decryptWebhook(updated);
}

export async function listAutomationDeliveries(input: {
  webhookId?: string;
  status?: string;
}): Promise<AutomationDelivery[]> {
  if (input.status !== undefined && !['pending', 'delivered', 'dead'].includes(input.status)) {
    throw errors.validation([{ field: 'status', message: 'Unsupported delivery status.' }]);
  }
  const rows = await prisma.automationDelivery.findMany({
    where: {
      ...(input.webhookId ? { webhookId: input.webhookId } : {}),
      ...(input.status ? { status: input.status } : {}),
    },
    include: {
      event: { select: { type: true, resourceType: true, resourceId: true } },
      webhook: { select: { name: true } },
    },
    orderBy: { createdAt: 'desc' },
    take: 100,
  });
  return rows.map((row) => ({
    id: row.id,
    webhookId: row.webhookId,
    webhookName: row.webhook.name,
    eventId: row.eventId,
    eventType: row.event.type as AutomationDelivery['eventType'],
    resourceType: row.event.resourceType as AutomationDelivery['resourceType'],
    resourceId: row.event.resourceId,
    status: row.status as AutomationDelivery['status'],
    attempts: row.attempts,
    nextAttemptAt: row.status === 'pending' ? row.nextAttemptAt.toISOString() : undefined,
    deliveredAt: row.deliveredAt?.toISOString(),
    lastStatusCode: row.lastStatusCode ?? undefined,
    lastErrorCode: row.lastErrorCode ?? undefined,
    createdAt: row.createdAt.toISOString(),
  }));
}

export async function retryAutomationDelivery(id: string): Promise<AutomationDelivery> {
  const existing = await prisma.automationDelivery.findUnique({
    where: { id },
    include: {
      event: { select: { type: true, resourceType: true, resourceId: true } },
      webhook: { select: { name: true, status: true } },
    },
  });
  if (!existing) throw errors.notFound('not_found', 'Delivery not found.');
  if (existing.webhook.status === 'revoked') throw errors.conflict('Webhook is revoked.');
  if (existing.status !== 'dead') {
    throw errors.conflict(
      'Only dead-letter deliveries can be retried. Pending rows retry automatically.',
    );
  }
  const row = await prisma.automationDelivery.update({
    where: { id },
    data: {
      status: 'pending',
      attempts: 0,
      nextAttemptAt: new Date(),
      leaseUntil: null,
      lastErrorCode: null,
    },
    include: {
      event: { select: { type: true, resourceType: true, resourceId: true } },
      webhook: { select: { name: true } },
    },
  });
  return {
    id: row.id,
    webhookId: row.webhookId,
    webhookName: row.webhook.name,
    eventId: row.eventId,
    eventType: row.event.type as AutomationDelivery['eventType'],
    resourceType: row.event.resourceType as AutomationDelivery['resourceType'],
    resourceId: row.event.resourceId,
    status: row.status as AutomationDelivery['status'],
    attempts: row.attempts,
    nextAttemptAt: row.nextAttemptAt.toISOString(),
    createdAt: row.createdAt.toISOString(),
  };
}
