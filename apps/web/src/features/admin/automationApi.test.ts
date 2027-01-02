// Unit tests for the automation admin API service (machine clients, signed
// webhooks, deliveries).
//
// Only the HTTP transport (`lib/api`.api) is mocked. Every test asserts the
// verb, path, and body each function sends, plus that the decoded response is
// returned untouched. The `confirmWorkspace` guard flag is exercised both
// ways: it must appear in the body only when the user confirmed workspace-wide
// access, and never leak into a plain assigned-mode request.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  AutomationClient,
  AutomationClientSecretResult,
  AutomationDelivery,
  AutomationEventType,
  AutomationScope,
  AutomationWebhook,
  AutomationWebhookSecretResult,
} from '@custotal/contracts/automation';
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
} from './automationApi';

const h = vi.hoisted(() => ({
  get: vi.fn(),
  post: vi.fn(),
  patch: vi.fn(),
  del: vi.fn(),
}));

vi.mock('../../lib/api', async () => {
  const actual = await vi.importActual<typeof import('../../lib/api')>('../../lib/api');
  return {
    toQueryString: actual.toQueryString,
    ApiError: actual.ApiError,
    api: { get: h.get, post: h.post, patch: h.patch, del: h.del },
  };
});

const CLIENT: AutomationClient = {
  id: 'ac1',
  name: 'n8n sync',
  clientId: 'cid_abc',
  ownerId: 'u1',
  ownerName: 'Ada Lovelace',
  accessMode: 'assigned',
  scopes: ['meta:read', 'contacts:read'],
  status: 'active',
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-02T00:00:00Z',
};

const WEBHOOK: AutomationWebhook = {
  id: 'w1',
  name: 'n8n prod hook',
  url: 'https://n8n.example.com/webhook/custotal',
  events: ['contact.created', 'task.completed'],
  status: 'active',
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-02T00:00:00Z',
};

const DELIVERY: AutomationDelivery = {
  id: 'd1',
  webhookId: 'w1',
  webhookName: 'n8n prod hook',
  eventId: 'e1',
  eventType: 'contact.created',
  resourceType: 'contact',
  resourceId: 'c1',
  status: 'dead',
  attempts: 5,
  lastStatusCode: 500,
  lastErrorCode: 'delivery_failed',
  createdAt: '2026-01-03T00:00:00Z',
};

describe('automationApi', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    h.get.mockResolvedValue(undefined);
    h.post.mockResolvedValue(undefined);
    h.patch.mockResolvedValue(undefined);
    h.del.mockResolvedValue({ ok: true });
  });

  describe('listAutomationClients', () => {
    it('unwraps the items envelope from the clients endpoint', async () => {
      const clients = [CLIENT];
      h.get.mockResolvedValueOnce({ items: clients });

      const result = await listAutomationClients();

      expect(h.get).toHaveBeenCalledWith('/api/admin/automation/clients');
      expect(result).toBe(clients);
    });

    it('propagates transport failures to the caller', async () => {
      h.get.mockRejectedValueOnce(new Error('unreachable'));

      await expect(listAutomationClients()).rejects.toThrow('unreachable');
    });
  });

  describe('createAutomationClient', () => {
    it('posts the input plus confirmWorkspace:true to the clients collection', async () => {
      const envelope: AutomationClientSecretResult = {
        client: { ...CLIENT, accessMode: 'workspace' },
        clientSecret: 'secret-once',
      };
      h.post.mockResolvedValueOnce(envelope);
      const input = {
        name: 'n8n sync',
        ownerId: 'u1',
        accessMode: 'workspace' as const,
        scopes: ['meta:read'] as AutomationScope[],
      };

      const result = await createAutomationClient(input, true);

      expect(h.post).toHaveBeenCalledWith('/api/admin/automation/clients', {
        ...input,
        confirmWorkspace: true,
      });
      expect(result).toBe(envelope);
    });

    it('omits the confirmWorkspace flag entirely for assigned mode', async () => {
      h.post.mockResolvedValueOnce({ client: CLIENT, clientSecret: 'secret-once' });

      await createAutomationClient(
        { name: 'n8n sync', ownerId: 'u1', accessMode: 'assigned', scopes: ['meta:read'] },
        false,
      );

      expect(h.post).toHaveBeenCalledWith('/api/admin/automation/clients', {
        name: 'n8n sync',
        ownerId: 'u1',
        accessMode: 'assigned',
        scopes: ['meta:read'],
      });
    });
  });

  describe('updateAutomationClient', () => {
    it('patches the item endpoint with the partial input and the confirm flag when set', async () => {
      h.patch.mockResolvedValueOnce({ ...CLIENT, accessMode: 'workspace' });

      const result = await updateAutomationClient(
        'ac1',
        { name: 'renamed', accessMode: 'workspace', scopes: ['meta:read'] },
        true,
      );

      expect(h.patch).toHaveBeenCalledWith('/api/admin/automation/clients/ac1', {
        name: 'renamed',
        accessMode: 'workspace',
        scopes: ['meta:read'],
        confirmWorkspace: true,
      });
      expect(result).toEqual({ ...CLIENT, accessMode: 'workspace' });
    });

    it('patches without the confirm flag when workspace access is not involved', async () => {
      h.patch.mockResolvedValueOnce(CLIENT);

      await updateAutomationClient('ac1', { name: 'renamed' }, false);

      expect(h.patch).toHaveBeenCalledWith('/api/admin/automation/clients/ac1', {
        name: 'renamed',
      });
    });
  });

  describe('rotateAutomationClientSecret', () => {
    it('posts to the rotate-secret endpoint and returns the new credential once', async () => {
      const envelope: AutomationClientSecretResult = {
        client: CLIENT,
        clientSecret: 'rotated-secret',
      };
      h.post.mockResolvedValueOnce(envelope);

      const result = await rotateAutomationClientSecret('ac1');

      expect(h.post).toHaveBeenCalledWith('/api/admin/automation/clients/ac1/rotate-secret', {});
      expect(result).toBe(envelope);
    });
  });

  describe('revokeAutomationClient', () => {
    it('posts to the revoke endpoint and returns the revoked client', async () => {
      const revoked = { ...CLIENT, status: 'revoked' as const };
      h.post.mockResolvedValueOnce(revoked);

      const result = await revokeAutomationClient('ac1');

      expect(h.post).toHaveBeenCalledWith('/api/admin/automation/clients/ac1/revoke', {});
      expect(result).toBe(revoked);
    });

    it('propagates failures so callers can surface an error toast', async () => {
      h.post.mockRejectedValueOnce(new Error('Forbidden'));

      await expect(revokeAutomationClient('ac1')).rejects.toThrow('Forbidden');
    });
  });

  describe('listAutomationWebhooks', () => {
    it('unwraps the items envelope from the webhooks endpoint', async () => {
      const webhooks = [WEBHOOK];
      h.get.mockResolvedValueOnce({ items: webhooks });

      const result = await listAutomationWebhooks();

      expect(h.get).toHaveBeenCalledWith('/api/admin/automation/webhooks');
      expect(result).toBe(webhooks);
    });
  });

  describe('createAutomationWebhook', () => {
    it('posts the input to the webhooks collection and returns the signing secret once', async () => {
      const envelope: AutomationWebhookSecretResult = {
        webhook: WEBHOOK,
        signingSecret: 'whsec_once',
      };
      h.post.mockResolvedValueOnce(envelope);
      const input = {
        name: 'n8n prod hook',
        url: 'https://n8n.example.com/webhook/custotal',
        events: ['contact.created'] as AutomationEventType[],
      };

      const result = await createAutomationWebhook(input);

      expect(h.post).toHaveBeenCalledWith('/api/admin/automation/webhooks', input);
      expect(result).toBe(envelope);
    });
  });

  describe('updateAutomationWebhook', () => {
    it('patches the item endpoint with the partial input', async () => {
      h.patch.mockResolvedValueOnce({ ...WEBHOOK, name: 'renamed' });

      const result = await updateAutomationWebhook('w1', { name: 'renamed' });

      expect(h.patch).toHaveBeenCalledWith('/api/admin/automation/webhooks/w1', {
        name: 'renamed',
      });
      expect(result).toEqual({ ...WEBHOOK, name: 'renamed' });
    });
  });

  describe('rotateAutomationWebhookSecret', () => {
    it('posts to the rotate-secret endpoint and returns the new signing secret', async () => {
      const envelope: AutomationWebhookSecretResult = {
        webhook: WEBHOOK,
        signingSecret: 'whsec_rotated',
      };
      h.post.mockResolvedValueOnce(envelope);

      const result = await rotateAutomationWebhookSecret('w1');

      expect(h.post).toHaveBeenCalledWith('/api/admin/automation/webhooks/w1/rotate-secret', {});
      expect(result).toBe(envelope);
    });
  });

  describe('setAutomationWebhookStatus', () => {
    it.each(['pause', 'resume', 'revoke'] as const)(
      'posts %s to the webhook status endpoint',
      async (action) => {
        h.post.mockResolvedValueOnce(WEBHOOK);

        const result = await setAutomationWebhookStatus('w1', action);

        expect(h.post).toHaveBeenCalledWith(`/api/admin/automation/webhooks/w1/${action}`, {});
        expect(result).toBe(WEBHOOK);
      },
    );
  });

  describe('listAutomationDeliveries', () => {
    it('unwraps the items envelope from the deliveries endpoint', async () => {
      const deliveries = [DELIVERY];
      h.get.mockResolvedValueOnce({ items: deliveries });

      const result = await listAutomationDeliveries();

      expect(h.get).toHaveBeenCalledWith('/api/admin/automation/deliveries');
      expect(result).toBe(deliveries);
    });
  });

  describe('retryAutomationDelivery', () => {
    it('posts to the retry endpoint and returns the updated delivery', async () => {
      const retried = { ...DELIVERY, status: 'pending' as const };
      h.post.mockResolvedValueOnce(retried);

      const result = await retryAutomationDelivery('d1');

      expect(h.post).toHaveBeenCalledWith('/api/admin/automation/deliveries/d1/retry', {});
      expect(result).toBe(retried);
    });

    it('propagates failures so callers can surface an error toast', async () => {
      h.post.mockRejectedValueOnce(new Error('Retry failed'));

      await expect(retryAutomationDelivery('d1')).rejects.toThrow('Retry failed');
    });
  });
});
