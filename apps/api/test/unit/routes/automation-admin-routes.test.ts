// Unit tests for the automation admin routes (machine/client lifecycle).
// The admin service layer is mocked; the real auth gate (`authedUser`) and the
// automation-enabled gate run for real against hand-rolled req/res doubles.
import type { Mock } from 'vitest';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  automationEnabled: true,
}));

vi.mock('../../../src/db.ts', () => ({
  prisma: { session: { findFirst: vi.fn(), update: vi.fn() } },
}));

vi.mock('../../../src/config.ts', () => ({
  env: {
    get automation() {
      return { enabled: state.automationEnabled, webhooksEnabled: true };
    },
  },
}));

vi.mock('../../../src/services/automation-admin-service.ts', () => ({
  listAutomationClients: vi.fn(),
  createAutomationClient: vi.fn(),
  updateAutomationClient: vi.fn(),
  rotateAutomationClientSecret: vi.fn(),
  revokeAutomationClient: vi.fn(),
  listAutomationWebhooks: vi.fn(),
  createAutomationWebhook: vi.fn(),
  updateAutomationWebhook: vi.fn(),
  rotateAutomationWebhookSecret: vi.fn(),
  setAutomationWebhookStatus: vi.fn(),
  listAutomationDeliveries: vi.fn(),
  retryAutomationDelivery: vi.fn(),
}));

import * as admin from '../../../src/services/automation-admin-service.ts';
import { automationAdminRouter } from '../../../src/routes/automation-admin-routes.ts';
import { call, routerGuards } from '../../support/mocks/router.ts';
import { mockReq, mockRes } from '../../support/mocks/express.ts';
import type {
  AutomationClient,
  AutomationDelivery,
  AutomationWebhook,
} from '@custotal/contracts/automation';

const service = admin as unknown as Record<keyof typeof admin, Mock>;

const UUID = '9f6b1e22-3a41-4c8d-8a1b-2c3d4e5f6a7b';
const client = { id: UUID, name: 'n8n' } as unknown as AutomationClient;
const webhook = { id: UUID, name: 'outbound' } as unknown as AutomationWebhook;
const delivery = { id: UUID, status: 'dead' } as unknown as AutomationDelivery;

beforeEach(() => {
  vi.clearAllMocks();
  state.automationEnabled = true;
  service.listAutomationClients.mockResolvedValue([client]);
  service.createAutomationClient.mockResolvedValue({ client, clientSecret: 'cts_new' });
  service.updateAutomationClient.mockResolvedValue(client);
  service.rotateAutomationClientSecret.mockResolvedValue({ client, clientSecret: 'cts_rotated' });
  service.revokeAutomationClient.mockResolvedValue(client);
  service.listAutomationWebhooks.mockResolvedValue([webhook]);
  service.createAutomationWebhook.mockResolvedValue({ webhook, signingSecret: 'whsec_new' });
  service.updateAutomationWebhook.mockResolvedValue(webhook);
  service.rotateAutomationWebhookSecret.mockResolvedValue({ webhook, signingSecret: 'whsec_rot' });
  service.setAutomationWebhookStatus.mockResolvedValue(webhook);
  service.listAutomationDeliveries.mockResolvedValue([delivery]);
  service.retryAutomationDelivery.mockResolvedValue(delivery);
});

describe('router wiring', () => {
  it('gates the whole router behind the automation feature flag', () => {
    const gate = routerGuards(automationAdminRouter)[0];
    expect(gate).toBeDefined();
  });

  it('requires an authenticated user on mutating routes', async () => {
    const { done } = call(automationAdminRouter, 'post', '/clients', {
      user: null,
      body: { name: 'n8n', ownerId: 'user-9', accessMode: 'assigned', scopes: [] },
    });
    await expect(done).rejects.toMatchObject({ status: 401 });
    expect(service.createAutomationClient).not.toHaveBeenCalled();
  });
});

describe('automation-disabled gate', () => {
  it('answers 404 for any admin route when automation is off', () => {
    state.automationEnabled = false;
    const gate = routerGuards(automationAdminRouter)[0]!;
    const next = vi.fn();
    gate(mockReq(), mockRes() as never, next);
    const error = (next as unknown as Mock).mock.lastCall![0] as {
      status?: number;
      code?: string;
    };
    expect(error.status).toBe(404);
    expect(error.code).toBe('not_found');
  });
});

describe('client lifecycle routes', () => {
  it('GET /clients lists clients', async () => {
    const { res, done } = call(automationAdminRouter, 'get', '/clients');
    await done;
    expect(service.listAutomationClients).toHaveBeenCalledWith();
    expect(res.body).toEqual({ items: [client] });
  });

  it('POST /clients creates a client with the acting admin and confirmation flag', async () => {
    const body = {
      name: 'n8n',
      ownerId: 'user-9',
      accessMode: 'workspace',
      scopes: ['accounts:read'],
      confirmWorkspace: true,
    };
    const { res, done } = call(automationAdminRouter, 'post', '/clients', { body });
    await done;
    expect(service.createAutomationClient).toHaveBeenCalledWith(body, 'user-1', true);
    expect(res.statusCode).toBe(201);
    expect(res.body).toEqual({ client, clientSecret: 'cts_new' });
  });

  it('POST /clients forwards confirmWorkspace=false by default', async () => {
    const { done } = call(automationAdminRouter, 'post', '/clients', {
      body: { name: 'n8n', ownerId: 'user-9', accessMode: 'assigned', scopes: [] },
    });
    await done;
    expect(service.createAutomationClient).toHaveBeenCalledWith(expect.anything(), 'user-1', false);
  });

  it('POST /clients rejects a non-object body', async () => {
    const { done } = call(automationAdminRouter, 'post', '/clients', { body: 'nope' });
    await expect(done).rejects.toMatchObject({ status: 400 });
  });

  it('PATCH /clients/:id updates with the id and confirmation flag', async () => {
    const { done } = call(automationAdminRouter, 'patch', '/clients/:id', {
      params: { id: UUID },
      body: { name: 'renamed', confirmWorkspace: true },
    });
    await done;
    expect(service.updateAutomationClient).toHaveBeenCalledWith(
      UUID,
      { name: 'renamed', confirmWorkspace: true },
      true,
    );
  });

  it('PATCH /clients/:id answers 404 for a non-uuid id', async () => {
    const { done } = call(automationAdminRouter, 'patch', '/clients/:id', {
      params: { id: 'abc' },
      body: { name: 'renamed' },
    });
    await expect(done).rejects.toMatchObject({ status: 404 });
  });

  it('POST /clients/:id/rotate-secret rotates the secret', async () => {
    const { res, done } = call(automationAdminRouter, 'post', '/clients/:id/rotate-secret', {
      params: { id: UUID },
      body: {},
    });
    await done;
    expect(service.rotateAutomationClientSecret).toHaveBeenCalledWith(UUID);
    expect(res.body).toEqual({ client, clientSecret: 'cts_rotated' });
  });

  it('POST /clients/:id/revoke revokes the client', async () => {
    const { done } = call(automationAdminRouter, 'post', '/clients/:id/revoke', {
      params: { id: UUID },
      body: {},
    });
    await done;
    expect(service.revokeAutomationClient).toHaveBeenCalledWith(UUID);
  });
});

describe('webhook lifecycle routes', () => {
  it('GET /webhooks lists webhooks', async () => {
    const { res, done } = call(automationAdminRouter, 'get', '/webhooks');
    await done;
    expect(res.body).toEqual({ items: [webhook] });
  });

  it('POST /webhooks creates a webhook for the acting admin', async () => {
    const body = {
      name: 'outbound',
      url: 'https://hooks.example.com/x',
      events: ['account.created'],
    };
    const { res, done } = call(automationAdminRouter, 'post', '/webhooks', { body });
    await done;
    expect(service.createAutomationWebhook).toHaveBeenCalledWith(body, 'user-1');
    expect(res.statusCode).toBe(201);
    expect(res.body).toEqual({ webhook, signingSecret: 'whsec_new' });
  });

  it('PATCH /webhooks/:id updates the webhook', async () => {
    const body = { name: 'renamed' };
    const { done } = call(automationAdminRouter, 'patch', '/webhooks/:id', {
      params: { id: UUID },
      body,
    });
    await done;
    expect(service.updateAutomationWebhook).toHaveBeenCalledWith(UUID, body);
  });

  it('POST /webhooks/:id/rotate-secret rotates the signing secret', async () => {
    const { done } = call(automationAdminRouter, 'post', '/webhooks/:id/rotate-secret', {
      params: { id: UUID },
      body: {},
    });
    await done;
    expect(service.rotateAutomationWebhookSecret).toHaveBeenCalledWith(UUID);
  });

  it('pause, resume and revoke map to explicit statuses', async () => {
    await call(automationAdminRouter, 'post', '/webhooks/:id/pause', {
      params: { id: UUID },
      body: {},
    }).done;
    await call(automationAdminRouter, 'post', '/webhooks/:id/resume', {
      params: { id: UUID },
      body: {},
    }).done;
    await call(automationAdminRouter, 'post', '/webhooks/:id/revoke', {
      params: { id: UUID },
      body: {},
    }).done;
    expect(service.setAutomationWebhookStatus).toHaveBeenNthCalledWith(1, UUID, 'paused');
    expect(service.setAutomationWebhookStatus).toHaveBeenNthCalledWith(2, UUID, 'active');
    expect(service.setAutomationWebhookStatus).toHaveBeenNthCalledWith(3, UUID, 'revoked');
  });
});

describe('delivery routes', () => {
  it('GET /deliveries lists deliveries without filters', async () => {
    const { res, done } = call(automationAdminRouter, 'get', '/deliveries');
    await done;
    expect(service.listAutomationDeliveries).toHaveBeenCalledWith({
      webhookId: undefined,
      status: undefined,
    });
    expect(res.body).toEqual({ items: [delivery] });
  });

  it('GET /deliveries forwards webhookId and status filters', async () => {
    const { done } = call(automationAdminRouter, 'get', '/deliveries', {
      query: { webhookId: UUID, status: 'dead' },
    });
    await done;
    expect(service.listAutomationDeliveries).toHaveBeenCalledWith({
      webhookId: UUID,
      status: 'dead',
    });
  });

  it('rejects a non-uuid webhookId with 404', async () => {
    const { done } = call(automationAdminRouter, 'get', '/deliveries', {
      query: { webhookId: 'abc' },
    });
    await expect(done).rejects.toMatchObject({ status: 404 });
  });

  it('rejects multi-valued query parameters', async () => {
    const { done } = call(automationAdminRouter, 'get', '/deliveries', {
      query: { status: ['pending', 'dead'] },
    });
    await expect(done).rejects.toMatchObject({ status: 400 });
  });

  it('POST /deliveries/:id/retry requeues a dead delivery', async () => {
    const { done } = call(automationAdminRouter, 'post', '/deliveries/:id/retry', {
      params: { id: UUID },
      body: {},
    });
    await done;
    expect(service.retryAutomationDelivery).toHaveBeenCalledWith(UUID);
  });
});
