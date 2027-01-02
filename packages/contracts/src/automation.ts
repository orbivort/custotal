// Custotal automation integration contract.
//
// This is deliberately vendor-neutral: n8n is a consumer of the Automation API
// and signed webhooks, not a protocol assumption. Scopes, event names and the
// admin payloads live here so the API, SPA and docs cannot drift apart.

import type { Account, Contact, Interaction, Opportunity, Task } from './domain.ts';

export const AUTOMATION_ACCESS_MODES = ['assigned', 'workspace'] as const;
export type AutomationAccessMode = (typeof AUTOMATION_ACCESS_MODES)[number];

export const AUTOMATION_SCOPES = [
  'meta:read',
  'accounts:read',
  'accounts:write',
  'contacts:read',
  'contacts:write',
  'opportunities:read',
  'opportunities:write',
  'tasks:read',
  'tasks:write',
  'interactions:read',
  'interactions:write',
] as const;
export type AutomationScope = (typeof AUTOMATION_SCOPES)[number];

export const AUTOMATION_CLIENT_STATUSES = ['active', 'revoked'] as const;
export type AutomationClientStatus = (typeof AUTOMATION_CLIENT_STATUSES)[number];

export const AUTOMATION_WEBHOOK_STATUSES = ['active', 'paused', 'revoked'] as const;
export type AutomationWebhookStatus = (typeof AUTOMATION_WEBHOOK_STATUSES)[number];

export const AUTOMATION_DELIVERY_STATUSES = ['pending', 'delivered', 'dead'] as const;
export type AutomationDeliveryStatus = (typeof AUTOMATION_DELIVERY_STATUSES)[number];

export const AUTOMATION_EVENT_TYPES = [
  'account.created',
  'account.updated',
  'contact.created',
  'contact.updated',
  'opportunity.created',
  'opportunity.updated',
  'opportunity.stage_changed',
  'task.created',
  'task.updated',
  'task.completed',
  'task.reopened',
  'interaction.created',
  'interaction.updated',
] as const;
export type AutomationEventType = (typeof AUTOMATION_EVENT_TYPES)[number];

export type AutomationResourceType = 'account' | 'contact' | 'opportunity' | 'task' | 'interaction';

/** Stable, content-free notification body. The id also travels in a header. */
export interface AutomationEventPayload {
  id: string;
  type: AutomationEventType;
  occurredAt: string;
  resource: {
    type: AutomationResourceType;
    id: string;
  };
}

export interface AutomationClient {
  id: string;
  name: string;
  clientId: string;
  ownerId: string;
  ownerName: string;
  accessMode: AutomationAccessMode;
  scopes: AutomationScope[];
  status: AutomationClientStatus;
  createdAt: string;
  updatedAt: string;
}

export interface AutomationClientSecretResult {
  client: AutomationClient;
  /** Returned exactly once, at creation or rotation. Never stored in plaintext. */
  clientSecret: string;
  secretExpiresAt?: string;
}

export interface AutomationWebhook {
  id: string;
  name: string;
  url: string;
  events: AutomationEventType[];
  status: AutomationWebhookStatus;
  createdAt: string;
  updatedAt: string;
  lastDeliveryAt?: string;
}

export interface AutomationWebhookSecretResult {
  webhook: AutomationWebhook;
  /** Returned exactly once, at creation or rotation. */
  signingSecret: string;
}

export interface AutomationDelivery {
  id: string;
  webhookId: string;
  webhookName: string;
  eventId: string;
  eventType: AutomationEventType;
  resourceType: AutomationResourceType;
  resourceId: string;
  status: AutomationDeliveryStatus;
  attempts: number;
  nextAttemptAt?: string;
  deliveredAt?: string;
  lastStatusCode?: number;
  lastErrorCode?: string;
  createdAt: string;
}

export interface CreateAutomationClientInput {
  name: string;
  ownerId: string;
  accessMode: AutomationAccessMode;
  scopes: AutomationScope[];
}

export interface UpdateAutomationClientInput {
  name?: string;
  accessMode?: AutomationAccessMode;
  scopes?: AutomationScope[];
}

export interface CreateAutomationWebhookInput {
  name: string;
  url: string;
  events: AutomationEventType[];
}

export interface UpdateAutomationWebhookInput {
  name?: string;
  url?: string;
  events?: AutomationEventType[];
}

export interface AutomationMeta {
  stages: Array<{
    id: string;
    name: string;
    order: number;
    classification: string;
  }>;
  owners: Array<{ id: string; name: string }>;
}

export interface AutomationListResult<T> {
  items: T[];
  total: number;
  page?: number;
  pageSize?: number;
}

export interface AutomationAccountInput {
  name?: string;
  industry?: string;
  website?: string;
  phone?: string;
  billingAddress?: string;
  notes?: string;
  ownerId?: string;
}

export interface AutomationContactInput {
  firstName?: string;
  lastName?: string;
  email?: string;
  phone?: string;
  jobTitle?: string;
  company?: string;
  address?: string;
  notes?: string;
  status?: 'active' | 'inactive';
  accountLinks?: Array<{ accountId: string; primary?: boolean; role?: string }>;
}

export interface AutomationOpportunityInput {
  name?: string;
  contactId?: string;
  accountId?: string;
  valueMinor?: number;
  currency?: string;
  expectedCloseDate?: string;
  stageId?: string;
  probability?: number;
  probabilityManual?: boolean;
  ownerId?: string;
  description?: string;
  lossReason?: string;
}

export interface AutomationTaskInput {
  title?: string;
  description?: string;
  dueDate?: string;
  priority?: 'high' | 'medium' | 'low';
  status?: 'open' | 'completed';
  assigneeId?: string;
  contactId?: string;
  accountId?: string;
  opportunityId?: string;
}

export interface AutomationInteractionInput {
  type?: 'email' | 'call' | 'meeting' | 'note' | 'other';
  dateTime?: string;
  channel?: string;
  direction?: 'inbound' | 'outbound';
  summary?: string;
  contactId?: string;
  accountId?: string;
  opportunityId?: string;
  taskId?: string;
  responsibleUserId?: string;
}

export interface AutomationWriteInputByResource {
  account: AutomationAccountInput;
  contact: AutomationContactInput;
  opportunity: AutomationOpportunityInput;
  task: AutomationTaskInput;
  interaction: AutomationInteractionInput;
}

export type AutomationRecord = Account | Contact | Opportunity | Task | Interaction;

/** Fields accepted by each write endpoint. Query keys are allowlisted in the API. */
export const AUTOMATION_WRITE_FIELDS = {
  account: ['name', 'industry', 'website', 'phone', 'billingAddress', 'notes', 'ownerId'],
  contact: [
    'firstName',
    'lastName',
    'email',
    'phone',
    'jobTitle',
    'company',
    'address',
    'notes',
    'status',
    'accountLinks',
  ],
  opportunity: [
    'name',
    'contactId',
    'accountId',
    'valueMinor',
    'currency',
    'expectedCloseDate',
    'stageId',
    'probability',
    'probabilityManual',
    'ownerId',
    'description',
    'lossReason',
  ],
  task: [
    'title',
    'description',
    'dueDate',
    'priority',
    'status',
    'assigneeId',
    'contactId',
    'accountId',
    'opportunityId',
  ],
  interaction: [
    'type',
    'dateTime',
    'channel',
    'direction',
    'summary',
    'contactId',
    'accountId',
    'opportunityId',
    'taskId',
    'responsibleUserId',
  ],
} as const satisfies Record<AutomationResourceType, readonly string[]>;

export function isAutomationAccessMode(value: unknown): value is AutomationAccessMode {
  return (
    typeof value === 'string' && (AUTOMATION_ACCESS_MODES as readonly string[]).includes(value)
  );
}

export function isAutomationScope(value: unknown): value is AutomationScope {
  return typeof value === 'string' && (AUTOMATION_SCOPES as readonly string[]).includes(value);
}

export function isAutomationEventType(value: unknown): value is AutomationEventType {
  return typeof value === 'string' && (AUTOMATION_EVENT_TYPES as readonly string[]).includes(value);
}

export function isAutomationResourceType(value: unknown): value is AutomationResourceType {
  return (
    value === 'account' ||
    value === 'contact' ||
    value === 'opportunity' ||
    value === 'task' ||
    value === 'interaction'
  );
}

/** Returns a de-duplicated, validated scope list, or null if any entry is unknown. */
export function parseAutomationScopes(value: unknown): AutomationScope[] | null {
  if (!Array.isArray(value) || value.length === 0 || value.length > AUTOMATION_SCOPES.length) {
    return null;
  }
  const result: AutomationScope[] = [];
  for (const entry of value) {
    if (!isAutomationScope(entry)) return null;
    if (!result.includes(entry)) result.push(entry);
  }
  return result;
}

export function parseAutomationEventTypes(value: unknown): AutomationEventType[] | null {
  if (!Array.isArray(value) || value.length === 0 || value.length > AUTOMATION_EVENT_TYPES.length) {
    return null;
  }
  const result: AutomationEventType[] = [];
  for (const entry of value) {
    if (!isAutomationEventType(entry)) return null;
    if (!result.includes(entry)) result.push(entry);
  }
  return result;
}
