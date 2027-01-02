// Admin mock handlers for the n8n/automation integration: machine clients,
// signed webhooks and delivery attempts. Mirrors the real backend's contract —
// secrets are returned exactly once and never persisted in plaintext.
import { http } from 'msw';
import type {
  AutomationClient,
  AutomationDelivery,
  AutomationWebhook,
} from '@custotal/contracts/automation';
import { parseAutomationEventTypes, parseAutomationScopes } from '@custotal/contracts/automation';
import { recordAudit } from '../db/audit';
import { getDB, persist } from '../db/store';
import { adminGate, err, genId, json, nowISO } from './helpers';

// Demo-mode stand-ins. The browser mock cannot hold real credentials, so the
// store keeps only metadata; secrets are random values shown once, like the
// real API.
const clients: AutomationClient[] = [];
const webhooks: AutomationWebhook[] = [];
const deliveries: AutomationDelivery[] = [];

function randomSecret(prefix: string): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  const base64 = btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
  return `${prefix}_${base64}`;
}

function isHttpUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === 'https:';
  } catch {
    return false;
  }
}

function findClient(id: string): number {
  return clients.findIndex((c) => c.id === id);
}

function findWebhook(id: string): number {
  return webhooks.findIndex((w) => w.id === id);
}

export const automationAdminHandlers = [
  // ---- Machine clients ---------------------------------------------------
  http.get('/api/admin/automation/clients', () => {
    const admin = adminGate();
    if (admin instanceof Response) return admin;
    return json({ items: [...clients].sort((a, b) => a.name.localeCompare(b.name)) });
  }),

  http.post('/api/admin/automation/clients', async ({ request }) => {
    const admin = adminGate();
    if (admin instanceof Response) return admin;
    const body = (await request.json()) as {
      name?: string;
      ownerId?: string;
      accessMode?: string;
      scopes?: string[];
      confirmWorkspace?: boolean;
    };
    const db = getDB();

    const name = body.name?.trim() ?? '';
    const owner = db.users.find((u) => u.id === body.ownerId);
    if (!name) return err(400, 'validation', 'Client name is required.');
    if (!owner) return err(400, 'validation', 'Unknown record owner.');
    if (body.accessMode !== 'assigned' && body.accessMode !== 'workspace') {
      return err(400, 'validation', 'Access mode must be "assigned" or "workspace".');
    }
    if (body.accessMode === 'workspace' && body.confirmWorkspace !== true) {
      return err(400, 'workspace_confirmation_required', 'Workspace access requires confirmation.');
    }
    const scopes = parseAutomationScopes(body.scopes);
    if (!scopes) {
      return err(400, 'validation', 'Scopes must be a non-empty list of known scopes.');
    }

    const now = nowISO();
    const client: AutomationClient = {
      id: genId('ac'),
      name,
      clientId: `ac-${crypto.randomUUID().replaceAll('-', '').slice(0, 24)}`,
      ownerId: owner.id,
      ownerName: owner.name,
      accessMode: body.accessMode,
      scopes,
      status: 'active',
      createdAt: now,
      updatedAt: now,
    };
    clients.push(client);
    recordAudit({
      action: 'create',
      entity: 'automation_client',
      entityId: client.id,
      after: { ...client },
    });
    persist();
    return json({ client, clientSecret: randomSecret('acs'), secretExpiresAt: undefined }, 201);
  }),

  http.patch('/api/admin/automation/clients/:id', async ({ request, params }) => {
    const admin = adminGate();
    if (admin instanceof Response) return admin;
    const index = findClient(params.id as string);
    if (index < 0) return err(404, 'not_found', 'Automation client not found.');
    const body = (await request.json()) as {
      name?: string;
      accessMode?: string;
      scopes?: string[];
      confirmWorkspace?: boolean;
    };
    const existing = clients[index];
    const next: AutomationClient = { ...existing, updatedAt: nowISO() };
    if (body.name !== undefined) {
      const name = body.name.trim();
      if (!name) return err(400, 'validation', 'Client name is required.');
      next.name = name;
    }
    if (body.accessMode !== undefined) {
      if (body.accessMode !== 'assigned' && body.accessMode !== 'workspace') {
        return err(400, 'validation', 'Access mode must be "assigned" or "workspace".');
      }
      if (body.accessMode === 'workspace' && body.confirmWorkspace !== true) {
        return err(
          400,
          'workspace_confirmation_required',
          'Workspace access requires confirmation.',
        );
      }
      next.accessMode = body.accessMode;
    }
    if (body.scopes !== undefined) {
      const scopes = parseAutomationScopes(body.scopes);
      if (!scopes)
        return err(400, 'validation', 'Scopes must be a non-empty list of known scopes.');
      next.scopes = scopes;
    }
    recordAudit({
      action: 'update',
      entity: 'automation_client',
      entityId: next.id,
      before: { ...existing },
      after: { ...next },
    });
    clients[index] = next;
    persist();
    return json(next);
  }),

  http.post('/api/admin/automation/clients/:id/rotate-secret', ({ params }) => {
    const admin = adminGate();
    if (admin instanceof Response) return admin;
    const index = findClient(params.id as string);
    if (index < 0) return err(404, 'not_found', 'Automation client not found.');
    const client = clients[index];
    const overlapUntil = new Date(Date.now() + 24 * 3600_000).toISOString();
    recordAudit({
      action: 'update',
      entity: 'automation_client',
      entityId: client.id,
    });
    persist();
    return json({ client, clientSecret: randomSecret('acs'), secretExpiresAt: overlapUntil });
  }),

  http.post('/api/admin/automation/clients/:id/revoke', ({ params }) => {
    const admin = adminGate();
    if (admin instanceof Response) return admin;
    const index = findClient(params.id as string);
    if (index < 0) return err(404, 'not_found', 'Automation client not found.');
    const existing = clients[index];
    const next: AutomationClient = { ...existing, status: 'revoked', updatedAt: nowISO() };
    recordAudit({
      action: 'update',
      entity: 'automation_client',
      entityId: next.id,
      before: { ...existing },
      after: { ...next },
    });
    clients[index] = next;
    persist();
    return json(next);
  }),

  // ---- Webhooks ----------------------------------------------------------
  http.get('/api/admin/automation/webhooks', () => {
    const admin = adminGate();
    if (admin instanceof Response) return admin;
    return json({ items: [...webhooks].sort((a, b) => a.name.localeCompare(b.name)) });
  }),

  http.post('/api/admin/automation/webhooks', async ({ request }) => {
    const admin = adminGate();
    if (admin instanceof Response) return admin;
    const body = (await request.json()) as {
      name?: string;
      url?: string;
      events?: string[];
    };
    const name = body.name?.trim() ?? '';
    const url = body.url?.trim() ?? '';
    if (!name) return err(400, 'validation', 'Webhook name is required.');
    if (!isHttpUrl(url)) {
      return err(400, 'validation', 'Webhook URL must be a valid HTTPS origin.');
    }
    const events = parseAutomationEventTypes(body.events);
    if (!events) return err(400, 'validation', 'Events must be a non-empty list of known events.');

    const now = nowISO();
    const webhook: AutomationWebhook = {
      id: genId('aw'),
      name,
      url,
      events,
      status: 'active',
      createdAt: now,
      updatedAt: now,
    };
    webhooks.push(webhook);
    recordAudit({
      action: 'create',
      entity: 'automation_webhook',
      entityId: webhook.id,
      after: { ...webhook },
    });
    persist();
    return json({ webhook, signingSecret: randomSecret('whs') }, 201);
  }),

  http.patch('/api/admin/automation/webhooks/:id', async ({ request, params }) => {
    const admin = adminGate();
    if (admin instanceof Response) return admin;
    const index = findWebhook(params.id as string);
    if (index < 0) return err(404, 'not_found', 'Webhook not found.');
    const body = (await request.json()) as { name?: string; url?: string; events?: string[] };
    const existing = webhooks[index];
    const next: AutomationWebhook = { ...existing, updatedAt: nowISO() };
    if (body.name !== undefined) {
      const name = body.name.trim();
      if (!name) return err(400, 'validation', 'Webhook name is required.');
      next.name = name;
    }
    if (body.url !== undefined) {
      const url = body.url.trim();
      if (!isHttpUrl(url)) {
        return err(400, 'validation', 'Webhook URL must be a valid HTTPS origin.');
      }
      next.url = url;
    }
    if (body.events !== undefined) {
      const events = parseAutomationEventTypes(body.events);
      if (!events)
        return err(400, 'validation', 'Events must be a non-empty list of known events.');
      next.events = events;
    }
    recordAudit({
      action: 'update',
      entity: 'automation_webhook',
      entityId: next.id,
      before: { ...existing, url: existing.url },
      after: { ...next },
    });
    webhooks[index] = next;
    persist();
    return json(next);
  }),

  http.post('/api/admin/automation/webhooks/:id/rotate-secret', ({ params }) => {
    const admin = adminGate();
    if (admin instanceof Response) return admin;
    const index = findWebhook(params.id as string);
    if (index < 0) return err(404, 'not_found', 'Webhook not found.');
    recordAudit({ action: 'update', entity: 'automation_webhook', entityId: webhooks[index].id });
    persist();
    return json({ webhook: webhooks[index], signingSecret: randomSecret('whs') });
  }),

  http.post('/api/admin/automation/webhooks/:id/pause', ({ params }) => {
    return webhookStatus(params.id as string, 'paused');
  }),
  http.post('/api/admin/automation/webhooks/:id/resume', ({ params }) => {
    return webhookStatus(params.id as string, 'active');
  }),
  http.post('/api/admin/automation/webhooks/:id/revoke', ({ params }) => {
    return webhookStatus(params.id as string, 'revoked');
  }),

  // ---- Deliveries --------------------------------------------------------
  http.get('/api/admin/automation/deliveries', () => {
    const admin = adminGate();
    if (admin instanceof Response) return admin;
    return json({
      items: [...deliveries].sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 100),
    });
  }),

  http.post('/api/admin/automation/deliveries/:id/retry', ({ params }) => {
    const admin = adminGate();
    if (admin instanceof Response) return admin;
    const delivery = deliveries.find((d) => d.id === params.id);
    if (!delivery) return err(404, 'not_found', 'Delivery not found.');
    if (delivery.status !== 'dead') {
      return err(400, 'validation', 'Only dead deliveries can be retried.');
    }
    const next: AutomationDelivery = {
      ...delivery,
      status: 'pending',
      attempts: delivery.attempts + 1,
      nextAttemptAt: nowISO(),
      lastErrorCode: undefined,
      lastStatusCode: undefined,
    };
    const index = deliveries.indexOf(delivery);
    deliveries[index] = next;
    persist();
    return json(next);
  }),
];

function webhookStatus(id: string, status: AutomationWebhook['status']) {
  const admin = adminGate();
  if (admin instanceof Response) return admin;
  const index = findWebhook(id);
  if (index < 0) return err(404, 'not_found', 'Webhook not found.');
  const existing = webhooks[index];
  const next: AutomationWebhook = { ...existing, status, updatedAt: nowISO() };
  recordAudit({
    action: 'update',
    entity: 'automation_webhook',
    entityId: next.id,
    before: { ...existing },
    after: { ...next },
  });
  webhooks[index] = next;
  persist();
  return json(next);
}
