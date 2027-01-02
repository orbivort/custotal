import { useMemo, useState, type ReactNode } from 'react';
import { PageHeader } from '../../components/PageHeader';
import { Badge } from '../../components/ui/Badge';
import { Button } from '../../components/ui/Button';
import { EmptyState, ErrorBanner, LoadingBlock } from '../../components/ui/Feedback';
import { Field, Input, Select } from '../../components/ui/Field';
import { Modal } from '../../components/ui/Modal';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog';
import { useToast } from '../../components/toast';
import { useQuery } from '../../lib/hooks';
import { formatDateTime } from '../../lib/format';
import { useInstance } from '../auth/InstanceContext';
import { useSession } from '../auth/SessionContext';
import { useMeta } from '../meta/MetaContext';
import { AdminNav } from './AdminNav';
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
import {
  AUTOMATION_ACCESS_MODES,
  AUTOMATION_EVENT_TYPES,
  AUTOMATION_SCOPES,
  type AutomationAccessMode,
  type AutomationClient,
  type AutomationEventType,
  type AutomationScope,
  type AutomationWebhook,
} from '@custotal/contracts/automation';

const SCOPE_LABELS: Record<AutomationScope, string> = {
  'meta:read': 'Read stages and owners',
  'accounts:read': 'Read accounts',
  'accounts:write': 'Write accounts',
  'contacts:read': 'Read contacts',
  'contacts:write': 'Write contacts',
  'opportunities:read': 'Read opportunities',
  'opportunities:write': 'Write opportunities',
  'tasks:read': 'Read tasks',
  'tasks:write': 'Write tasks',
  'interactions:read': 'Read interactions',
  'interactions:write': 'Write interactions',
};

const EVENT_LABELS: Record<AutomationEventType, string> = {
  'account.created': 'Account created',
  'account.updated': 'Account updated',
  'contact.created': 'Contact created',
  'contact.updated': 'Contact updated',
  'opportunity.created': 'Opportunity created',
  'opportunity.updated': 'Opportunity updated',
  'opportunity.stage_changed': 'Opportunity stage changed',
  'task.created': 'Task created',
  'task.updated': 'Task updated',
  'task.completed': 'Task completed',
  'task.reopened': 'Task reopened',
  'interaction.created': 'Interaction created',
  'interaction.updated': 'Interaction updated',
};

const accessLabel: Record<AutomationAccessMode, string> = {
  assigned: 'Assigned to owner',
  workspace: 'Whole workspace',
};

type ClientForm = {
  id?: string;
  name: string;
  ownerId: string;
  accessMode: AutomationAccessMode;
  scopes: AutomationScope[];
  confirmWorkspace: boolean;
};

type WebhookForm = {
  id?: string;
  name: string;
  url: string;
  events: AutomationEventType[];
};

type ConfirmAction = {
  title: string;
  message: string;
  confirmLabel: string;
  destructive?: boolean;
  run: () => Promise<void>;
};

type Revealed = {
  title: string;
  values: Array<{ label: string; value: string }>;
  note: string;
};

function ToggleChip({
  checked,
  onChange,
  children,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  children: ReactNode;
}) {
  return (
    <label className="flex cursor-pointer items-start gap-2 rounded-md border border-line px-3 py-2 text-13 text-ink transition-colors hover:bg-fill">
      <input
        type="checkbox"
        className="mt-0.5 size-4 accent-forest"
        checked={checked}
        onChange={(event) => onChange(event.target.checked)}
      />
      <span>{children}</span>
    </label>
  );
}

export default function AutomationPage() {
  const instance = useInstance();
  const { user: currentUser } = useSession();
  const { users } = useMeta();
  const toast = useToast();

  const enabled = instance.state === 'ok' && instance.info.automation?.enabled === true;
  const webhooksEnabled =
    enabled && instance.state === 'ok' && instance.info.automation?.webhooksEnabled === true;

  const clientsQuery = useQuery(
    () => (enabled ? listAutomationClients() : Promise.resolve([])),
    [enabled],
  );
  const webhooksQuery = useQuery(
    () => (webhooksEnabled ? listAutomationWebhooks() : Promise.resolve([])),
    [webhooksEnabled],
  );
  const deliveriesQuery = useQuery(
    () => (enabled ? listAutomationDeliveries() : Promise.resolve([])),
    [enabled],
  );
  const clients = useMemo(() => clientsQuery.data ?? [], [clientsQuery.data]);
  const webhooks = useMemo(() => webhooksQuery.data ?? [], [webhooksQuery.data]);
  const deliveries = useMemo(() => deliveriesQuery.data ?? [], [deliveriesQuery.data]);

  const [clientForm, setClientForm] = useState<ClientForm | null>(null);
  const [webhookForm, setWebhookForm] = useState<WebhookForm | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [revealed, setRevealed] = useState<Revealed | null>(null);
  const [confirmAction, setConfirmAction] = useState<ConfirmAction | null>(null);
  const [working, setWorking] = useState(false);

  function openNewClient() {
    setFormError(null);
    setClientForm({
      name: '',
      ownerId: currentUser?.id ?? users[0]?.id ?? '',
      accessMode: 'assigned',
      scopes: ['meta:read'],
      confirmWorkspace: false,
    });
  }

  function openEditClient(client: AutomationClient) {
    setFormError(null);
    setClientForm({
      id: client.id,
      name: client.name,
      ownerId: client.ownerId,
      accessMode: client.accessMode,
      scopes: [...client.scopes],
      confirmWorkspace: client.accessMode === 'workspace',
    });
  }

  async function submitClient() {
    if (!clientForm || saving) return;
    setSaving(true);
    setFormError(null);
    try {
      if (clientForm.id) {
        await updateAutomationClient(
          clientForm.id,
          {
            name: clientForm.name,
            accessMode: clientForm.accessMode,
            scopes: clientForm.scopes,
          },
          clientForm.confirmWorkspace,
        );
        setClientForm(null);
        toast.show('Automation client updated', 'success');
      } else {
        const result = await createAutomationClient(
          {
            name: clientForm.name,
            ownerId: clientForm.ownerId,
            accessMode: clientForm.accessMode,
            scopes: clientForm.scopes,
          },
          clientForm.confirmWorkspace,
        );
        setClientForm(null);
        setRevealed({
          title: 'Client credential created',
          values: [
            { label: 'Client ID', value: result.client.clientId },
            { label: 'Client secret', value: result.clientSecret },
          ],
          note: 'Copy the secret now. It is shown once and stored only as a hash.',
        });
      }
      await clientsQuery.refetch();
    } catch (error) {
      setFormError(error instanceof Error ? error.message : 'Could not save the client.');
    } finally {
      setSaving(false);
    }
  }

  function openNewWebhook() {
    setFormError(null);
    setWebhookForm({ name: '', url: '', events: ['contact.created'] });
  }

  function openEditWebhook(webhook: AutomationWebhook) {
    setFormError(null);
    setWebhookForm({
      id: webhook.id,
      name: webhook.name,
      url: webhook.url,
      events: [...webhook.events],
    });
  }

  async function submitWebhook() {
    if (!webhookForm || saving) return;
    setSaving(true);
    setFormError(null);
    try {
      if (webhookForm.id) {
        await updateAutomationWebhook(webhookForm.id, {
          name: webhookForm.name,
          url: webhookForm.url,
          events: webhookForm.events,
        });
        setWebhookForm(null);
        toast.show('Webhook updated', 'success');
      } else {
        const result = await createAutomationWebhook({
          name: webhookForm.name,
          url: webhookForm.url,
          events: webhookForm.events,
        });
        setWebhookForm(null);
        setRevealed({
          title: 'Webhook created',
          values: [{ label: 'Signing secret', value: result.signingSecret }],
          note: 'Copy the signing secret now. It is shown once and stored encrypted; the n8n workflow must verify every request with it.',
        });
      }
      await webhooksQuery.refetch();
    } catch (error) {
      setFormError(error instanceof Error ? error.message : 'Could not save the webhook.');
    } finally {
      setSaving(false);
    }
  }

  async function perform(action: () => Promise<void>) {
    if (working) return;
    setWorking(true);
    try {
      await action();
    } catch (error) {
      toast.show(error instanceof Error ? error.message : 'The action failed.', 'error');
    } finally {
      setWorking(false);
    }
  }

  function copySecret(value: string) {
    void navigator.clipboard
      ?.writeText(value)
      .then(() => toast.show('Copied to clipboard', 'success'))
      .catch(() => toast.show('Could not copy. Select the value manually.', 'error'));
  }

  if (instance.state === 'loading') {
    return (
      <div className="space-y-6">
        <PageHeader
          title="Automation"
          subtitle="Machine access and signed webhooks for n8n workflows."
        />
        <AdminNav />
        <LoadingBlock label="Checking integration configuration…" />
      </div>
    );
  }

  return (
    <div className="space-y-6 animate-fade-up">
      <PageHeader
        title="Automation"
        subtitle="Scoped machine access and signed, retried event delivery for n8n."
        actions={
          enabled ? (
            <>
              <Button onClick={openNewClient}>
                <span aria-hidden="true">+</span> New client
              </Button>
              {webhooksEnabled ? (
                <Button variant="secondary" onClick={openNewWebhook}>
                  <span aria-hidden="true">+</span> New webhook
                </Button>
              ) : null}
            </>
          ) : undefined
        }
      />

      <AdminNav />

      {!enabled ? (
        <div className="plate p-6">
          <h2 className="font-display text-lg text-ink">Automation API is disabled</h2>
          <p className="mt-2 max-w-2xl text-sm text-ink-muted">
            Set <code className="font-mono text-13">AUTOMATION_ENABLED=true</code> in the API
            environment and restart the service. Outbound webhooks additionally require
            operator-approved HTTPS origins and an encryption keyring.
          </p>
        </div>
      ) : (
        <>
          {!webhooksEnabled ? (
            <div className="rounded-lg border border-warn/30 bg-warn/5 px-4 py-3 text-sm text-ink-muted">
              Inbound automation is enabled. Outbound webhooks stay disabled until
              <code className="mx-1 font-mono text-13">AUTOMATION_WEBHOOK_ALLOWED_ORIGINS</code>
              and <code className="font-mono text-13">AUTOMATION_WEBHOOK_KEYS</code> are configured.
            </div>
          ) : null}

          <section className="space-y-3" aria-labelledby="automation-clients-heading">
            <div>
              <h2 id="automation-clients-heading" className="font-display text-lg text-ink">
                API clients
              </h2>
              <p className="text-sm text-ink-muted">
                OAuth 2.0 client credentials for n8n. Secrets are shown once and can be rotated with
                a 24-hour overlap.
              </p>
            </div>
            {clientsQuery.error ? <ErrorBanner message={clientsQuery.error} /> : null}
            {clientsQuery.loading ? (
              <LoadingBlock label="Loading clients…" />
            ) : clients.length === 0 ? (
              <EmptyState
                title="No automation clients"
                description="Create a client, grant only the scopes the workflow needs, and paste its client ID and secret into n8n's OAuth2 credential."
              />
            ) : (
              <div className="overflow-x-auto plate">
                <ul className="divide-y hairline">
                  {clients.map((client) => (
                    <li key={client.id} className="px-5 py-4">
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <p className="text-15 font-medium text-ink">{client.name}</p>
                            <Badge tone={client.status === 'active' ? 'success' : 'neutral'}>
                              {client.status === 'active' ? 'Active' : 'Revoked'}
                            </Badge>
                            <Badge tone={client.accessMode === 'workspace' ? 'warn' : 'info'}>
                              {accessLabel[client.accessMode]}
                            </Badge>
                          </div>
                          <p className="mt-1 text-13 text-ink-muted">
                            Owner: {client.ownerName} · Client ID:{' '}
                            <code className="font-mono text-12">{client.clientId}</code>
                          </p>
                          <p className="mt-1 text-13 text-ink-muted">
                            {client.scopes.map((scope) => SCOPE_LABELS[scope]).join(' · ')}
                          </p>
                        </div>
                        {client.status === 'active' ? (
                          <div className="flex flex-wrap items-center gap-2">
                            <Button
                              size="sm"
                              variant="secondary"
                              onClick={() => openEditClient(client)}
                            >
                              Edit
                            </Button>
                            <Button
                              size="sm"
                              variant="secondary"
                              disabled={working}
                              onClick={() =>
                                setConfirmAction({
                                  title: 'Rotate client secret?',
                                  message:
                                    'The previous secret stays valid for up to 24 hours so the n8n credential can be updated without downtime. Revoke the client to invalidate access immediately.',
                                  confirmLabel: 'Rotate secret',
                                  run: async () => {
                                    const result = await rotateAutomationClientSecret(client.id);
                                    setRevealed({
                                      title: 'Client secret rotated',
                                      values: [
                                        { label: 'Client ID', value: result.client.clientId },
                                        { label: 'New client secret', value: result.clientSecret },
                                      ],
                                      note: 'The previous secret expires within 24 hours. Update the n8n credential now.',
                                    });
                                    await clientsQuery.refetch();
                                  },
                                })
                              }
                            >
                              Rotate secret
                            </Button>
                            <Button
                              size="sm"
                              variant="danger"
                              disabled={working}
                              onClick={() =>
                                setConfirmAction({
                                  title: 'Revoke automation client?',
                                  message: `“${client.name}” will lose access immediately. Existing access tokens and client secrets stop working.`,
                                  confirmLabel: 'Revoke client',
                                  destructive: true,
                                  run: async () => {
                                    await revokeAutomationClient(client.id);
                                    toast.show('Client revoked', 'success');
                                    await clientsQuery.refetch();
                                  },
                                })
                              }
                            >
                              Revoke
                            </Button>
                          </div>
                        ) : null}
                      </div>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </section>

          {webhooksEnabled ? (
            <section className="space-y-3" aria-labelledby="automation-webhooks-heading">
              <div>
                <h2 id="automation-webhooks-heading" className="font-display text-lg text-ink">
                  Webhooks
                </h2>
                <p className="text-sm text-ink-muted">
                  Destinations must be on the operator allowlist. Payloads contain ids only; n8n
                  reads the record through the API after verifying the signature.
                </p>
              </div>
              {webhooksQuery.error ? <ErrorBanner message={webhooksQuery.error} /> : null}
              {webhooksQuery.loading ? (
                <LoadingBlock label="Loading webhooks…" />
              ) : webhooks.length === 0 ? (
                <EmptyState
                  title="No webhook destinations"
                  description="Add an n8n production webhook URL and choose which record changes it should receive."
                />
              ) : (
                <div className="overflow-x-auto plate">
                  <ul className="divide-y hairline">
                    {webhooks.map((webhook) => (
                      <li key={webhook.id} className="px-5 py-4">
                        <div className="flex flex-wrap items-start justify-between gap-3">
                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-2">
                              <p className="text-15 font-medium text-ink">{webhook.name}</p>
                              <Badge
                                tone={
                                  webhook.status === 'active'
                                    ? 'success'
                                    : webhook.status === 'paused'
                                      ? 'warn'
                                      : 'neutral'
                                }
                              >
                                {webhook.status}
                              </Badge>
                            </div>
                            <p className="mt-1 break-all text-13 text-ink-muted">{webhook.url}</p>
                            <p className="mt-1 text-13 text-ink-muted">
                              {webhook.events.map((event) => EVENT_LABELS[event]).join(' · ')}
                            </p>
                            {webhook.lastDeliveryAt ? (
                              <p className="mt-1 text-12 text-ink-faint">
                                Last delivered {formatDateTime(webhook.lastDeliveryAt)}
                              </p>
                            ) : null}
                          </div>
                          {webhook.status !== 'revoked' ? (
                            <div className="flex flex-wrap items-center gap-2">
                              <Button
                                size="sm"
                                variant="secondary"
                                onClick={() => openEditWebhook(webhook)}
                              >
                                Edit
                              </Button>
                              {webhook.status === 'active' ? (
                                <Button
                                  size="sm"
                                  variant="secondary"
                                  disabled={working}
                                  onClick={() =>
                                    perform(async () => {
                                      await setAutomationWebhookStatus(webhook.id, 'pause');
                                      toast.show('Webhook paused', 'success');
                                      await webhooksQuery.refetch();
                                    })
                                  }
                                >
                                  Pause
                                </Button>
                              ) : (
                                <Button
                                  size="sm"
                                  variant="secondary"
                                  disabled={working}
                                  onClick={() =>
                                    perform(async () => {
                                      await setAutomationWebhookStatus(webhook.id, 'resume');
                                      toast.show('Webhook resumed', 'success');
                                      await webhooksQuery.refetch();
                                    })
                                  }
                                >
                                  Resume
                                </Button>
                              )}
                              <Button
                                size="sm"
                                variant="secondary"
                                disabled={working || webhook.status !== 'paused'}
                                title={
                                  webhook.status !== 'paused'
                                    ? 'Pause the webhook before rotating its signing secret.'
                                    : undefined
                                }
                                onClick={() =>
                                  setConfirmAction({
                                    title: 'Rotate signing secret?',
                                    message:
                                      'The webhook must stay paused while n8n is updated. Pending deliveries are signed with the new secret after you resume.',
                                    confirmLabel: 'Rotate secret',
                                    run: async () => {
                                      const result = await rotateAutomationWebhookSecret(
                                        webhook.id,
                                      );
                                      setRevealed({
                                        title: 'Signing secret rotated',
                                        values: [
                                          {
                                            label: 'New signing secret',
                                            value: result.signingSecret,
                                          },
                                        ],
                                        note: 'Update the verification secret in n8n, then resume the webhook.',
                                      });
                                      await webhooksQuery.refetch();
                                    },
                                  })
                                }
                              >
                                Rotate secret
                              </Button>
                              <Button
                                size="sm"
                                variant="danger"
                                disabled={working}
                                onClick={() =>
                                  setConfirmAction({
                                    title: 'Revoke webhook?',
                                    message: `“${webhook.name}” will stop receiving events. Pending deliveries are no longer sent.`,
                                    confirmLabel: 'Revoke webhook',
                                    destructive: true,
                                    run: async () => {
                                      await setAutomationWebhookStatus(webhook.id, 'revoke');
                                      toast.show('Webhook revoked', 'success');
                                      await webhooksQuery.refetch();
                                    },
                                  })
                                }
                              >
                                Revoke
                              </Button>
                            </div>
                          ) : null}
                        </div>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </section>
          ) : null}

          <section className="space-y-3" aria-labelledby="automation-deliveries-heading">
            <div className="flex flex-wrap items-end justify-between gap-3">
              <div>
                <h2 id="automation-deliveries-heading" className="font-display text-lg text-ink">
                  Recent deliveries
                </h2>
                <p className="text-sm text-ink-muted">
                  Delivery metadata only. Payloads never appear here or in logs.
                </p>
              </div>
              <Button
                size="sm"
                variant="ghost"
                disabled={deliveriesQuery.isFetching}
                onClick={() => void deliveriesQuery.refetch()}
              >
                Refresh
              </Button>
            </div>
            {deliveriesQuery.error ? <ErrorBanner message={deliveriesQuery.error} /> : null}
            {deliveriesQuery.loading ? (
              <LoadingBlock label="Loading deliveries…" />
            ) : deliveries.length === 0 ? (
              <EmptyState
                title="No webhook deliveries"
                description="Events are queued when a signed-in user changes a record. Automation writes do not emit events."
              />
            ) : (
              <div className="overflow-x-auto plate">
                <table className="w-full text-left text-13">
                  <thead className="border-b hairline text-12 uppercase tracking-wide text-ink-faint">
                    <tr>
                      <th className="px-4 py-2 font-medium">Event</th>
                      <th className="px-4 py-2 font-medium">Webhook</th>
                      <th className="px-4 py-2 font-medium">Status</th>
                      <th className="px-4 py-2 font-medium">Attempts</th>
                      <th className="px-4 py-2 font-medium">Last error</th>
                      <th className="px-4 py-2 font-medium">Created</th>
                      <th className="px-4 py-2" />
                    </tr>
                  </thead>
                  <tbody className="divide-y hairline">
                    {deliveries.map((delivery) => (
                      <tr key={delivery.id}>
                        <td className="px-4 py-2 text-ink">{delivery.eventType}</td>
                        <td className="px-4 py-2 text-ink-muted">{delivery.webhookName}</td>
                        <td className="px-4 py-2">
                          <Badge
                            tone={
                              delivery.status === 'delivered'
                                ? 'success'
                                : delivery.status === 'dead'
                                  ? 'danger'
                                  : 'neutral'
                            }
                          >
                            {delivery.status}
                          </Badge>
                        </td>
                        <td className="px-4 py-2 text-ink-muted">{delivery.attempts}</td>
                        <td className="px-4 py-2 text-ink-muted">
                          {delivery.lastStatusCode ? `${delivery.lastStatusCode} ` : ''}
                          {delivery.lastErrorCode ?? '—'}
                        </td>
                        <td className="px-4 py-2 text-ink-muted">
                          {formatDateTime(delivery.createdAt)}
                        </td>
                        <td className="px-4 py-2 text-right">
                          {delivery.status === 'dead' ? (
                            <Button
                              size="sm"
                              variant="secondary"
                              disabled={working}
                              onClick={() =>
                                perform(async () => {
                                  await retryAutomationDelivery(delivery.id);
                                  toast.show('Delivery queued for retry', 'success');
                                  await deliveriesQuery.refetch();
                                })
                              }
                            >
                              Retry
                            </Button>
                          ) : null}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </>
      )}

      <Modal
        open={clientForm !== null}
        onClose={() => setClientForm(null)}
        title={clientForm?.id ? 'Edit automation client' : 'New automation client'}
        wide
        footer={
          <>
            <Button variant="secondary" onClick={() => setClientForm(null)} disabled={saving}>
              Cancel
            </Button>
            <Button onClick={() => void submitClient()} disabled={saving}>
              {saving ? 'Saving…' : clientForm?.id ? 'Save changes' : 'Create client'}
            </Button>
          </>
        }
      >
        {clientForm ? (
          <div className="space-y-4">
            {formError ? <ErrorBanner message={formError} /> : null}
            <Field label="Name" htmlFor="automation-client-name" required>
              <Input
                id="automation-client-name"
                value={clientForm.name}
                maxLength={100}
                onChange={(event) => setClientForm({ ...clientForm, name: event.target.value })}
              />
            </Field>
            <Field label="Owner" htmlFor="automation-client-owner" required>
              <Select
                id="automation-client-owner"
                value={clientForm.ownerId}
                disabled={Boolean(clientForm.id)}
                onChange={(event) => setClientForm({ ...clientForm, ownerId: event.target.value })}
              >
                {users.map((user) => (
                  <option key={user.id} value={user.id}>
                    {user.name}
                  </option>
                ))}
              </Select>
            </Field>
            <Field
              label="Data access"
              htmlFor="automation-client-access"
              hint="Assigned limits reads and writes to records owned by the client owner. Whole workspace follows manager-level visibility."
              required
            >
              <Select
                id="automation-client-access"
                value={clientForm.accessMode}
                onChange={(event) =>
                  setClientForm({
                    ...clientForm,
                    accessMode: event.target.value as AutomationAccessMode,
                    confirmWorkspace: false,
                  })
                }
              >
                {AUTOMATION_ACCESS_MODES.map((mode) => (
                  <option key={mode} value={mode}>
                    {accessLabel[mode]}
                  </option>
                ))}
              </Select>
            </Field>
            {clientForm.accessMode === 'workspace' ? (
              <label className="flex items-start gap-2 rounded-md border border-warn/30 bg-warn/5 px-3 py-2 text-13 text-ink">
                <input
                  type="checkbox"
                  className="mt-0.5 size-4 accent-forest"
                  checked={clientForm.confirmWorkspace}
                  onChange={(event) =>
                    setClientForm({ ...clientForm, confirmWorkspace: event.target.checked })
                  }
                />
                <span>
                  I confirm this client may read and modify every record in the workspace that its
                  scopes allow.
                </span>
              </label>
            ) : null}
            <fieldset className="space-y-2">
              <legend className="text-sm font-medium text-ink-muted">Scopes</legend>
              <div className="grid gap-2 sm:grid-cols-2">
                {AUTOMATION_SCOPES.map((scope) => (
                  <ToggleChip
                    key={scope}
                    checked={clientForm.scopes.includes(scope)}
                    onChange={(checked) =>
                      setClientForm({
                        ...clientForm,
                        scopes: checked
                          ? [...clientForm.scopes, scope]
                          : clientForm.scopes.filter((entry) => entry !== scope),
                      })
                    }
                  >
                    {SCOPE_LABELS[scope]}
                  </ToggleChip>
                ))}
              </div>
            </fieldset>
            {!clientForm.id ? (
              <p className="text-12 text-ink-faint">
                The client secret is generated on save and shown exactly once.
              </p>
            ) : null}
          </div>
        ) : null}
      </Modal>

      <Modal
        open={webhookForm !== null}
        onClose={() => setWebhookForm(null)}
        title={webhookForm?.id ? 'Edit webhook' : 'New webhook'}
        wide
        footer={
          <>
            <Button variant="secondary" onClick={() => setWebhookForm(null)} disabled={saving}>
              Cancel
            </Button>
            <Button onClick={() => void submitWebhook()} disabled={saving}>
              {saving ? 'Saving…' : webhookForm?.id ? 'Save changes' : 'Create webhook'}
            </Button>
          </>
        }
      >
        {webhookForm ? (
          <div className="space-y-4">
            {formError ? <ErrorBanner message={formError} /> : null}
            <Field label="Name" htmlFor="automation-webhook-name" required>
              <Input
                id="automation-webhook-name"
                value={webhookForm.name}
                maxLength={100}
                onChange={(event) => setWebhookForm({ ...webhookForm, name: event.target.value })}
              />
            </Field>
            <Field
              label="n8n production webhook URL"
              htmlFor="automation-webhook-url"
              hint="Must be HTTPS and on the operator allowlist. Do not put credentials or query strings in the URL."
              required
            >
              <Input
                id="automation-webhook-url"
                value={webhookForm.url}
                placeholder="https://n8n.example.com/webhook/..."
                onChange={(event) => setWebhookForm({ ...webhookForm, url: event.target.value })}
              />
            </Field>
            <fieldset className="space-y-2">
              <legend className="text-sm font-medium text-ink-muted">Events</legend>
              <div className="grid gap-2 sm:grid-cols-2">
                {AUTOMATION_EVENT_TYPES.map((eventType) => (
                  <ToggleChip
                    key={eventType}
                    checked={webhookForm.events.includes(eventType)}
                    onChange={(checked) =>
                      setWebhookForm({
                        ...webhookForm,
                        events: checked
                          ? [...webhookForm.events, eventType]
                          : webhookForm.events.filter((entry) => entry !== eventType),
                      })
                    }
                  >
                    {EVENT_LABELS[eventType]}
                  </ToggleChip>
                ))}
              </div>
            </fieldset>
          </div>
        ) : null}
      </Modal>

      <Modal
        open={revealed !== null}
        onClose={() => setRevealed(null)}
        title={revealed?.title ?? 'Secret'}
        footer={<Button onClick={() => setRevealed(null)}>I have saved it</Button>}
      >
        {revealed ? (
          <div className="space-y-4">
            <p className="text-sm text-ink-muted">{revealed.note}</p>
            {revealed.values.map((entry) => (
              <div key={entry.label}>
                <p className="text-sm font-medium text-ink-muted">{entry.label}</p>
                <div className="mt-1 flex items-start gap-2 rounded-md border border-line-strong bg-cream px-3 py-2">
                  <code className="min-w-0 flex-1 break-all font-mono text-13 text-ink">
                    {entry.value}
                  </code>
                  <Button size="sm" variant="secondary" onClick={() => copySecret(entry.value)}>
                    Copy
                  </Button>
                </div>
              </div>
            ))}
            <p className="text-12 text-ink-faint">
              This value is not stored in the browser and cannot be retrieved again.
            </p>
          </div>
        ) : null}
      </Modal>

      <ConfirmDialog
        open={confirmAction !== null}
        title={confirmAction?.title ?? ''}
        message={confirmAction?.message ?? ''}
        confirmLabel={confirmAction?.confirmLabel}
        destructive={confirmAction?.destructive}
        onClose={() => setConfirmAction(null)}
        onConfirm={() => {
          const action = confirmAction;
          setConfirmAction(null);
          if (action) void perform(action.run);
        }}
      />
    </div>
  );
}
