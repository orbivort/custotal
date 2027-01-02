// Admin API for machine clients, signed webhooks and delivery attempts.
import { api } from '../../lib/api';
import type {
  AutomationClient,
  AutomationClientSecretResult,
  AutomationDelivery,
  AutomationWebhook,
  AutomationWebhookSecretResult,
  CreateAutomationClientInput,
  CreateAutomationWebhookInput,
  UpdateAutomationClientInput,
  UpdateAutomationWebhookInput,
} from '@custotal/contracts/automation';

interface Items<T> {
  items: T[];
}

export async function listAutomationClients(): Promise<AutomationClient[]> {
  return (await api.get<Items<AutomationClient>>('/api/admin/automation/clients')).items;
}

export async function createAutomationClient(
  input: CreateAutomationClientInput,
  confirmWorkspace: boolean,
): Promise<AutomationClientSecretResult> {
  return api.post<AutomationClientSecretResult>('/api/admin/automation/clients', {
    ...input,
    ...(confirmWorkspace ? { confirmWorkspace: true } : {}),
  });
}

export async function updateAutomationClient(
  id: string,
  input: UpdateAutomationClientInput,
  confirmWorkspace: boolean,
): Promise<AutomationClient> {
  return api.patch<AutomationClient>(`/api/admin/automation/clients/${id}`, {
    ...input,
    ...(confirmWorkspace ? { confirmWorkspace: true } : {}),
  });
}

export async function rotateAutomationClientSecret(
  id: string,
): Promise<AutomationClientSecretResult> {
  return api.post<AutomationClientSecretResult>(
    `/api/admin/automation/clients/${id}/rotate-secret`,
    {},
  );
}

export async function revokeAutomationClient(id: string): Promise<AutomationClient> {
  return api.post<AutomationClient>(`/api/admin/automation/clients/${id}/revoke`, {});
}

export async function listAutomationWebhooks(): Promise<AutomationWebhook[]> {
  return (await api.get<Items<AutomationWebhook>>('/api/admin/automation/webhooks')).items;
}

export async function createAutomationWebhook(
  input: CreateAutomationWebhookInput,
): Promise<AutomationWebhookSecretResult> {
  return api.post<AutomationWebhookSecretResult>('/api/admin/automation/webhooks', input);
}

export async function updateAutomationWebhook(
  id: string,
  input: UpdateAutomationWebhookInput,
): Promise<AutomationWebhook> {
  return api.patch<AutomationWebhook>(`/api/admin/automation/webhooks/${id}`, input);
}

export async function rotateAutomationWebhookSecret(
  id: string,
): Promise<AutomationWebhookSecretResult> {
  return api.post<AutomationWebhookSecretResult>(
    `/api/admin/automation/webhooks/${id}/rotate-secret`,
    {},
  );
}

export async function setAutomationWebhookStatus(
  id: string,
  action: 'pause' | 'resume' | 'revoke',
): Promise<AutomationWebhook> {
  return api.post<AutomationWebhook>(`/api/admin/automation/webhooks/${id}/${action}`, {});
}

export async function listAutomationDeliveries(): Promise<AutomationDelivery[]> {
  return (await api.get<Items<AutomationDelivery>>('/api/admin/automation/deliveries')).items;
}

export async function retryAutomationDelivery(id: string): Promise<AutomationDelivery> {
  return api.post<AutomationDelivery>(`/api/admin/automation/deliveries/${id}/retry`, {});
}
