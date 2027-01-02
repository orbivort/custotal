// Component tests for AutomationPage (machine clients, signed webhooks,
// deliveries).
//
// External collaborators are mocked so the tests focus on page behavior:
// - automationApi.*        -> list + mutation calls, secret envelopes
// - MetaContext.useMeta    -> owner options
// - SessionContext.useSession -> default owner for new clients
// - InstanceContext.useInstance -> automation/webhook feature flags
// - toast.useToast         -> action feedback
// The real `useQuery` hook, Modal, ConfirmDialog and AdminNav stay live so
// loading/error rendering and the confirm flow are exercised end to end.
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  AutomationClient,
  AutomationDelivery,
  AutomationWebhook,
} from '@custotal/contracts/automation';
import AutomationPage from './AutomationPage';

const h = vi.hoisted(() => ({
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
  useMeta: vi.fn(),
  useSession: vi.fn(),
  useInstance: vi.fn(),
  show: vi.fn(),
}));

vi.mock('./automationApi', () => ({
  listAutomationClients: h.listAutomationClients,
  createAutomationClient: h.createAutomationClient,
  updateAutomationClient: h.updateAutomationClient,
  rotateAutomationClientSecret: h.rotateAutomationClientSecret,
  revokeAutomationClient: h.revokeAutomationClient,
  listAutomationWebhooks: h.listAutomationWebhooks,
  createAutomationWebhook: h.createAutomationWebhook,
  updateAutomationWebhook: h.updateAutomationWebhook,
  rotateAutomationWebhookSecret: h.rotateAutomationWebhookSecret,
  setAutomationWebhookStatus: h.setAutomationWebhookStatus,
  listAutomationDeliveries: h.listAutomationDeliveries,
  retryAutomationDelivery: h.retryAutomationDelivery,
}));
vi.mock('../meta/MetaContext', () => ({ useMeta: h.useMeta }));
vi.mock('../auth/SessionContext', () => ({ useSession: h.useSession }));
vi.mock('../auth/InstanceContext', () => ({ useInstance: h.useInstance }));
vi.mock('../../components/toast', () => ({ useToast: () => ({ show: h.show }) }));

const CLIENT: AutomationClient = {
  id: 'ac1',
  name: 'n8n sync',
  clientId: 'cid_abc123',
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

const PAUSED_WEBHOOK: AutomationWebhook = {
  ...WEBHOOK,
  id: 'w2',
  name: 'n8n paused',
  status: 'paused',
};

const DELIVERIES: AutomationDelivery[] = [
  {
    id: 'd1',
    webhookId: 'w1',
    webhookName: 'n8n prod hook',
    eventId: 'e1',
    eventType: 'contact.created',
    resourceType: 'contact',
    resourceId: 'c1',
    status: 'delivered',
    attempts: 1,
    deliveredAt: '2026-01-03T00:00:00Z',
    createdAt: '2026-01-03T00:00:00Z',
  },
  {
    id: 'd2',
    webhookId: 'w1',
    webhookName: 'n8n prod hook',
    eventId: 'e2',
    eventType: 'task.completed',
    resourceType: 'task',
    resourceId: 't1',
    status: 'dead',
    attempts: 5,
    lastStatusCode: 500,
    lastErrorCode: 'delivery_failed',
    createdAt: '2026-01-04T00:00:00Z',
  },
];

function infoWith(automation?: { enabled: boolean; webhooksEnabled: boolean } | null) {
  return {
    orgName: 'Custotal',
    version: '1.0.0',
    environment: 'development',
    hostname: 'localhost',
    allowPasswordReset: true,
    setupRequired: false,
    sso: { enabled: false, displayName: 'Keycloak' },
    automation,
  };
}

function renderPage() {
  return render(
    <MemoryRouter>
      <AutomationPage />
    </MemoryRouter>,
  );
}

function clientRow(name: string): HTMLElement {
  const text = screen.getByText(name);
  return text.closest('li') ?? text.parentElement!;
}

async function openModal(openButtonName: RegExp) {
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: openButtonName }));
  return user;
}

describe('AutomationPage', () => {
  afterEach(cleanup);

  beforeEach(() => {
    vi.clearAllMocks();
    h.useMeta.mockReturnValue({
      users: [
        { id: 'u1', name: 'Ada Lovelace' },
        { id: 'u2', name: 'Grace Hopper' },
      ],
    });
    h.useSession.mockReturnValue({ user: { id: 'u1', name: 'Ada Lovelace' } });
    h.useInstance.mockReturnValue({
      state: 'ok',
      info: infoWith({ enabled: true, webhooksEnabled: true }),
    });
    h.show.mockResolvedValue(undefined);
    h.listAutomationClients.mockResolvedValue([]);
    h.listAutomationWebhooks.mockResolvedValue([]);
    h.listAutomationDeliveries.mockResolvedValue([]);
    h.createAutomationClient.mockResolvedValue({
      client: CLIENT,
      clientSecret: 'secret-shown-once',
    });
    h.updateAutomationClient.mockResolvedValue(CLIENT);
    h.rotateAutomationClientSecret.mockResolvedValue({
      client: CLIENT,
      clientSecret: 'rotated-secret',
    });
    h.revokeAutomationClient.mockResolvedValue({ ...CLIENT, status: 'revoked' });
    h.createAutomationWebhook.mockResolvedValue({
      webhook: WEBHOOK,
      signingSecret: 'whsec-shown-once',
    });
    h.updateAutomationWebhook.mockResolvedValue(WEBHOOK);
    h.rotateAutomationWebhookSecret.mockResolvedValue({
      webhook: WEBHOOK,
      signingSecret: 'whsec-rotated',
    });
    h.setAutomationWebhookStatus.mockResolvedValue(WEBHOOK);
    h.retryAutomationDelivery.mockResolvedValue({ ...DELIVERIES[1], status: 'pending' });
  });

  describe('feature gating', () => {
    it('shows a loading state and makes no API calls while instance info loads', () => {
      h.useInstance.mockReturnValue({ state: 'loading', info: null });

      renderPage();

      expect(screen.getByText('Checking integration configuration…')).toBeInTheDocument();
      expect(h.listAutomationClients).not.toHaveBeenCalled();
      expect(h.listAutomationWebhooks).not.toHaveBeenCalled();
      expect(h.listAutomationDeliveries).not.toHaveBeenCalled();
    });

    it('explains how to enable the API and makes no API calls when automation is off', async () => {
      h.useInstance.mockReturnValue({ state: 'ok', info: infoWith(null) });

      renderPage();
      await screen.findByText('Automation API is disabled');

      expect(screen.getByText(/AUTOMATION_ENABLED=true/)).toBeInTheDocument();
      expect(h.listAutomationClients).not.toHaveBeenCalled();
      expect(h.listAutomationWebhooks).not.toHaveBeenCalled();
      expect(h.listAutomationDeliveries).not.toHaveBeenCalled();
      expect(screen.queryByRole('button', { name: /new client/i })).not.toBeInTheDocument();
    });

    it('warns that webhooks need operator configuration and skips the webhook section', async () => {
      h.useInstance.mockReturnValue({
        state: 'ok',
        info: infoWith({ enabled: true, webhooksEnabled: false }),
      });

      renderPage();

      await screen.findByText('API clients');
      expect(screen.getByText(/AUTOMATION_WEBHOOK_ALLOWED_ORIGINS/)).toBeInTheDocument();
      expect(screen.queryByRole('heading', { name: 'Webhooks' })).not.toBeInTheDocument();
      expect(h.listAutomationClients).toHaveBeenCalledTimes(1);
      expect(h.listAutomationDeliveries).toHaveBeenCalledTimes(1);
      expect(h.listAutomationWebhooks).not.toHaveBeenCalled();
    });
  });

  describe('lists and empty states', () => {
    it('renders clients, webhooks and deliveries when enabled', async () => {
      h.listAutomationClients.mockResolvedValue([CLIENT]);
      h.listAutomationWebhooks.mockResolvedValue([WEBHOOK]);
      h.listAutomationDeliveries.mockResolvedValue(DELIVERIES);

      renderPage();

      expect(await screen.findByText('n8n sync')).toBeInTheDocument();
      expect(screen.getByText('cid_abc123')).toBeInTheDocument();
      expect(screen.getByText('Read stages and owners · Read contacts')).toBeInTheDocument();
      expect(screen.getByText('https://n8n.example.com/webhook/custotal')).toBeInTheDocument();
      expect(screen.getByText('Contact created · Task completed')).toBeInTheDocument();
      const table = screen.getByRole('table');
      expect(within(table).getByText('contact.created')).toBeInTheDocument();
      expect(within(table).getByText('task.completed')).toBeInTheDocument();
      expect(within(table).getByText(/delivery_failed/)).toBeInTheDocument();
    });

    it('shows empty states when nothing is configured yet', async () => {
      renderPage();

      expect(await screen.findByText('No automation clients')).toBeInTheDocument();
      expect(screen.getByText('No webhook destinations')).toBeInTheDocument();
      expect(screen.getByText('No webhook deliveries')).toBeInTheDocument();
    });

    it('shows an error banner when the client list fails to load', async () => {
      h.listAutomationClients.mockRejectedValue(new Error('unreachable'));

      renderPage();

      expect(await screen.findByText('unreachable')).toBeInTheDocument();
    });
  });

  describe('client creation', () => {
    it('creates an assigned-mode client without the confirmWorkspace flag and reveals the secret once', async () => {
      renderPage();
      const user = await openModal(/new client/i);

      expect(screen.getByRole('dialog', { name: 'New automation client' })).toBeInTheDocument();
      await user.type(screen.getByLabelText(/^Name/), 'n8n sync');

      await user.click(screen.getByRole('button', { name: 'Create client' }));

      await screen.findByText('Client credential created');
      expect(
        screen.getByText(/Copy the secret now. It is shown once and stored only as a hash./),
      ).toBeInTheDocument();
      expect(screen.getByText('secret-shown-once')).toBeInTheDocument();
      expect(h.createAutomationClient).toHaveBeenCalledWith(
        { name: 'n8n sync', ownerId: 'u1', accessMode: 'assigned', scopes: ['meta:read'] },
        false,
      );
      await waitFor(() => expect(h.listAutomationClients).toHaveBeenCalledTimes(2));
    });

    it('requires the workspace confirmation checkbox before sending confirmWorkspace', async () => {
      renderPage();
      const user = await openModal(/new client/i);

      await user.type(screen.getByLabelText(/^Name/), 'workspace bot');
      expect(
        screen.queryByText(/may read and modify every record in the workspace/),
      ).not.toBeInTheDocument();

      await user.selectOptions(screen.getByLabelText(/^Data access/), 'workspace');
      const checkbox = screen.getByRole('checkbox', {
        name: /may read and modify every record in the workspace/,
      });
      await user.click(checkbox);
      expect(checkbox).toBeChecked();
      await user.click(screen.getByRole('button', { name: 'Create client' }));

      await screen.findByText('Client credential created');
      // The service layer receives the confirmation flag as its second
      // argument and is responsible for putting it in the request body.
      expect(h.createAutomationClient).toHaveBeenCalledWith(
        { name: 'workspace bot', ownerId: 'u1', accessMode: 'workspace', scopes: ['meta:read'] },
        true,
      );
    });

    it('defaults the owner to the signed-in user', async () => {
      renderPage();
      await openModal(/new client/i);

      const ownerSelect = screen.getByLabelText(/^Owner/) as HTMLSelectElement;
      expect(ownerSelect.value).toBe('u1');
    });

    it('shows a form error inside the modal when creation fails', async () => {
      h.createAutomationClient.mockRejectedValue(new Error('Name already in use'));
      renderPage();
      const user = await openModal(/new client/i);

      await user.type(screen.getByLabelText(/^Name/), 'n8n sync');
      await user.click(screen.getByRole('button', { name: 'Create client' }));

      expect(await screen.findByText('Name already in use')).toBeInTheDocument();
      expect(screen.getByRole('dialog', { name: 'New automation client' })).toBeInTheDocument();
    });
  });

  describe('scope toggles', () => {
    it('adds and removes scopes from the create payload', async () => {
      renderPage();
      const user = await openModal(/new client/i);

      await user.type(screen.getByLabelText(/^Name/), 'n8n sync');
      await user.click(screen.getByRole('checkbox', { name: 'Read contacts' }));
      await user.click(screen.getByRole('checkbox', { name: 'Read stages and owners' }));

      await user.click(screen.getByRole('button', { name: 'Create client' }));

      await screen.findByText('Client credential created');
      expect(h.createAutomationClient).toHaveBeenCalledWith(
        expect.objectContaining({ scopes: ['contacts:read'] }),
        false,
      );
    });
  });

  describe('client editing', () => {
    it('prefills the form, locks the owner, and sends update without ownerId', async () => {
      h.listAutomationClients.mockResolvedValue([CLIENT]);
      renderPage();
      const user = userEvent.setup();
      await screen.findByText('n8n sync');

      await user.click(within(clientRow('n8n sync')).getByRole('button', { name: 'Edit' }));
      const dialog = screen.getByRole('dialog', { name: 'Edit automation client' });
      const nameInput = within(dialog).getByLabelText(/^Name/) as HTMLInputElement;
      expect(nameInput.value).toBe('n8n sync');
      expect((within(dialog).getByLabelText(/^Owner/) as HTMLSelectElement).disabled).toBe(true);

      await user.clear(nameInput);
      await user.type(nameInput, 'renamed sync');
      await user.click(within(dialog).getByRole('button', { name: 'Save changes' }));

      await waitFor(() =>
        expect(h.updateAutomationClient).toHaveBeenCalledWith(
          'ac1',
          { name: 'renamed sync', accessMode: 'assigned', scopes: ['meta:read', 'contacts:read'] },
          false,
        ),
      );
      expect(h.show).toHaveBeenCalledWith('Automation client updated', 'success');
    });
  });

  describe('client lifecycle actions', () => {
    beforeEach(() => {
      h.listAutomationClients.mockResolvedValue([CLIENT]);
    });

    it('rotates the secret through the confirm dialog and shows the new value once', async () => {
      renderPage();
      const user = userEvent.setup();
      await screen.findByText('n8n sync');

      await user.click(
        within(clientRow('n8n sync')).getByRole('button', { name: 'Rotate secret' }),
      );

      const dialog = screen.getByRole('dialog', { name: 'Rotate client secret?' });
      expect(
        within(dialog).getByText(/previous secret stays valid for up to 24 hours/),
      ).toBeInTheDocument();
      await user.click(within(dialog).getByRole('button', { name: 'Rotate secret' }));

      await screen.findByText('Client secret rotated');
      expect(screen.getByText('rotated-secret')).toBeInTheDocument();
      expect(h.rotateAutomationClientSecret).toHaveBeenCalledWith('ac1');
      await waitFor(() => expect(h.listAutomationClients).toHaveBeenCalledTimes(2));
    });

    it('revokes the client through the confirm dialog with a success toast', async () => {
      renderPage();
      const user = userEvent.setup();
      await screen.findByText('n8n sync');

      await user.click(within(clientRow('n8n sync')).getByRole('button', { name: 'Revoke' }));

      const dialog = screen.getByRole('dialog', { name: 'Revoke automation client?' });
      await user.click(within(dialog).getByRole('button', { name: 'Revoke client' }));

      await waitFor(() => expect(h.revokeAutomationClient).toHaveBeenCalledWith('ac1'));
      expect(h.show).toHaveBeenCalledWith('Client revoked', 'success');
    });

    it('surfaces action failures as error toasts', async () => {
      h.revokeAutomationClient.mockRejectedValue(new Error('Forbidden'));
      renderPage();
      const user = userEvent.setup();
      await screen.findByText('n8n sync');

      await user.click(within(clientRow('n8n sync')).getByRole('button', { name: 'Revoke' }));
      const dialog = screen.getByRole('dialog', { name: 'Revoke automation client?' });
      await user.click(within(dialog).getByRole('button', { name: 'Revoke client' }));

      await waitFor(() => expect(h.show).toHaveBeenCalledWith('Forbidden', 'error'));
    });

    it('hides the action buttons for revoked clients', async () => {
      h.listAutomationClients.mockResolvedValue([{ ...CLIENT, status: 'revoked' }]);
      renderPage();

      await screen.findByText('n8n sync');
      expect(screen.getByText('Revoked')).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Revoke' })).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Rotate secret' })).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Edit' })).not.toBeInTheDocument();
    });
  });

  describe('webhook creation', () => {
    it('creates a webhook and reveals the signing secret once', async () => {
      renderPage();
      const user = await openModal(/new webhook/i);

      await user.type(
        screen.getByLabelText(/^n8n production webhook URL/),
        'https://n8n.example.com/webhook/x',
      );
      await user.click(screen.getByRole('button', { name: 'Create webhook' }));

      await screen.findByText('Webhook created');
      expect(screen.getByText(/must verify every request with it/)).toBeInTheDocument();
      expect(screen.getByText('whsec-shown-once')).toBeInTheDocument();
      expect(h.createAutomationWebhook).toHaveBeenCalledWith({
        name: '',
        url: 'https://n8n.example.com/webhook/x',
        events: ['contact.created'],
      });
    });

    it('toggles event subscriptions in the create payload', async () => {
      renderPage();
      const user = await openModal(/new webhook/i);

      await user.click(screen.getByRole('checkbox', { name: 'Contact created' }));
      await user.click(screen.getByRole('checkbox', { name: 'Task completed' }));
      await user.click(screen.getByRole('button', { name: 'Create webhook' }));

      await screen.findByText('Webhook created');
      expect(h.createAutomationWebhook).toHaveBeenCalledWith({
        name: '',
        url: '',
        events: ['task.completed'],
      });
    });

    it('edits an existing webhook with prefilled values', async () => {
      h.listAutomationWebhooks.mockResolvedValue([WEBHOOK]);
      renderPage();
      const user = userEvent.setup();
      await screen.findByText('n8n prod hook');

      await user.click(within(clientRow('n8n prod hook')).getByRole('button', { name: 'Edit' }));
      const dialog = screen.getByRole('dialog', { name: 'Edit webhook' });
      const urlInput = within(dialog).getByLabelText(
        /^n8n production webhook URL/,
      ) as HTMLInputElement;
      expect(urlInput.value).toBe('https://n8n.example.com/webhook/custotal');

      await user.click(within(dialog).getByRole('button', { name: 'Save changes' }));
      await waitFor(() =>
        expect(h.updateAutomationWebhook).toHaveBeenCalledWith('w1', {
          name: 'n8n prod hook',
          url: 'https://n8n.example.com/webhook/custotal',
          events: ['contact.created', 'task.completed'],
        }),
      );
      expect(h.show).toHaveBeenCalledWith('Webhook updated', 'success');
    });
  });

  describe('webhook lifecycle actions', () => {
    beforeEach(() => {
      h.listAutomationWebhooks.mockResolvedValue([WEBHOOK, PAUSED_WEBHOOK]);
    });

    it('pauses an active webhook directly', async () => {
      renderPage();
      const user = userEvent.setup();
      await screen.findByText('n8n prod hook');

      await user.click(within(clientRow('n8n prod hook')).getByRole('button', { name: 'Pause' }));

      await waitFor(() => expect(h.setAutomationWebhookStatus).toHaveBeenCalledWith('w1', 'pause'));
      expect(h.show).toHaveBeenCalledWith('Webhook paused', 'success');
    });

    it('resumes a paused webhook', async () => {
      renderPage();
      const user = userEvent.setup();
      await screen.findByText('n8n paused');

      await user.click(within(clientRow('n8n paused')).getByRole('button', { name: 'Resume' }));

      await waitFor(() =>
        expect(h.setAutomationWebhookStatus).toHaveBeenCalledWith('w2', 'resume'),
      );
      expect(h.show).toHaveBeenCalledWith('Webhook resumed', 'success');
    });

    it('only allows rotating the signing secret while paused', async () => {
      renderPage();
      await screen.findByText('n8n prod hook');

      const activeRotate = within(clientRow('n8n prod hook')).getByRole('button', {
        name: 'Rotate secret',
      });
      expect(activeRotate).toBeDisabled();
      expect(activeRotate).toHaveAccessibleDescription(
        'Pause the webhook before rotating its signing secret.',
      );

      await userEvent
        .setup()
        .click(within(clientRow('n8n paused')).getByRole('button', { name: 'Rotate secret' }));

      const dialog = screen.getByRole('dialog', { name: 'Rotate signing secret?' });
      await userEvent.setup().click(within(dialog).getByRole('button', { name: 'Rotate secret' }));

      await screen.findByText('Signing secret rotated');
      expect(h.rotateAutomationWebhookSecret).toHaveBeenCalledWith('w2');
    });

    it('revokes a webhook through the confirm dialog', async () => {
      renderPage();
      const user = userEvent.setup();
      await screen.findByText('n8n prod hook');

      await user.click(within(clientRow('n8n prod hook')).getByRole('button', { name: 'Revoke' }));
      const dialog = screen.getByRole('dialog', { name: 'Revoke webhook?' });
      await user.click(within(dialog).getByRole('button', { name: 'Revoke webhook' }));

      await waitFor(() =>
        expect(h.setAutomationWebhookStatus).toHaveBeenCalledWith('w1', 'revoke'),
      );
      expect(h.show).toHaveBeenCalledWith('Webhook revoked', 'success');
    });

    it('hides all actions for revoked webhooks', async () => {
      h.listAutomationWebhooks.mockResolvedValue([{ ...WEBHOOK, status: 'revoked' }]);
      renderPage();

      await screen.findByText('n8n prod hook');
      expect(screen.queryByRole('button', { name: 'Pause' })).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Edit' })).not.toBeInTheDocument();
    });
  });

  describe('deliveries', () => {
    beforeEach(() => {
      h.listAutomationDeliveries.mockResolvedValue(DELIVERIES);
    });

    it('offers retry only for dead deliveries', async () => {
      renderPage();

      const table = await screen.findByRole('table');
      const deadRow = screen.getByText('task.completed').closest('tr')!;
      expect(within(deadRow).getByRole('button', { name: 'Retry' })).toBeInTheDocument();

      const deliveredRow = within(table).getByText('contact.created').closest('tr')!;
      expect(within(deliveredRow).queryByRole('button', { name: 'Retry' })).not.toBeInTheDocument();
    });

    it('retries a dead delivery with a toast and a refetch', async () => {
      renderPage();
      const user = userEvent.setup();
      await screen.findByRole('table');

      await user.click(screen.getByRole('button', { name: 'Retry' }));

      await waitFor(() => expect(h.retryAutomationDelivery).toHaveBeenCalledWith('d2'));
      expect(h.show).toHaveBeenCalledWith('Delivery queued for retry', 'success');
      await waitFor(() => expect(h.listAutomationDeliveries).toHaveBeenCalledTimes(2));
    });

    it('surfaces retry failures as error toasts', async () => {
      h.retryAutomationDelivery.mockRejectedValue(new Error('still failing'));
      renderPage();
      const user = userEvent.setup();

      await screen.findByRole('table');
      await user.click(screen.getByRole('button', { name: 'Retry' }));

      await waitFor(() => expect(h.show).toHaveBeenCalledWith('still failing', 'error'));
    });
  });

  describe('revealed secret dialog', () => {
    it('copies the secret to the clipboard with a success toast', async () => {
      renderPage();
      const user = await openModal(/new client/i);
      // user-event installs its own clipboard stub during setup, so ours must
      // be defined afterwards to win.
      const writeText = vi.fn().mockResolvedValue(undefined);
      Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });

      await user.type(screen.getByLabelText(/^Name/), 'n8n sync');
      await user.click(screen.getByRole('button', { name: 'Create client' }));

      await screen.findByText('Client credential created');
      await user.click(
        within(screen.getByText('secret-shown-once').closest('div')!).getByRole('button', {
          name: 'Copy',
        }),
      );

      await waitFor(() => expect(writeText).toHaveBeenCalledWith('secret-shown-once'));
      expect(h.show).toHaveBeenCalledWith('Copied to clipboard', 'success');
    });

    it('closes on acknowledgement', async () => {
      renderPage();
      const user = await openModal(/new client/i);
      await user.type(screen.getByLabelText(/^Name/), 'n8n sync');
      await user.click(screen.getByRole('button', { name: 'Create client' }));

      await screen.findByText('Client credential created');
      await user.click(screen.getByRole('button', { name: 'I have saved it' }));

      await waitFor(() =>
        expect(
          screen.queryByRole('dialog', { name: 'Client credential created' }),
        ).not.toBeInTheDocument(),
      );
    });
  });
});
