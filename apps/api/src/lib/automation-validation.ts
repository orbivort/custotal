// Strict runtime validation for the automation write contract. Existing domain
// services remain the authority for business rules; this layer rejects shapes the
// interactive API would otherwise ignore or normalize silently.
import {
  AUTOMATION_WRITE_FIELDS,
  isAutomationResourceType,
  type AutomationResourceType,
} from '@custotal/contracts/automation';
import { errors, type FieldError } from './errors.ts';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function isUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID.test(value);
}

type FieldKind =
  | { kind: 'string'; max: number }
  | { kind: 'uuid' }
  | { kind: 'number'; integer?: boolean }
  | { kind: 'boolean' }
  | { kind: 'date' }
  | { kind: 'dateTime' }
  | { kind: 'enum'; values: readonly string[] }
  | { kind: 'links' };

const short = (max = 200): FieldKind => ({ kind: 'string', max });

const SPEC: Record<AutomationResourceType, Record<string, FieldKind>> = {
  account: {
    name: short(),
    industry: short(),
    website: short(2048),
    phone: short(100),
    billingAddress: short(2000),
    notes: short(10_000),
    ownerId: { kind: 'uuid' },
  },
  contact: {
    firstName: short(),
    lastName: short(),
    email: short(254),
    phone: short(100),
    jobTitle: short(),
    company: short(),
    address: short(2000),
    notes: short(10_000),
    status: { kind: 'enum', values: ['active', 'inactive'] },
    accountLinks: { kind: 'links' },
  },
  opportunity: {
    name: short(),
    contactId: { kind: 'uuid' },
    accountId: { kind: 'uuid' },
    valueMinor: { kind: 'number', integer: true },
    currency: { kind: 'string', max: 3 },
    expectedCloseDate: { kind: 'date' },
    stageId: { kind: 'uuid' },
    probability: { kind: 'number' },
    probabilityManual: { kind: 'boolean' },
    ownerId: { kind: 'uuid' },
    description: short(10_000),
    lossReason: short(2000),
  },
  task: {
    title: short(300),
    description: short(5000),
    dueDate: { kind: 'date' },
    priority: { kind: 'enum', values: ['high', 'medium', 'low'] },
    status: { kind: 'enum', values: ['open', 'completed'] },
    assigneeId: { kind: 'uuid' },
    contactId: { kind: 'uuid' },
    accountId: { kind: 'uuid' },
    opportunityId: { kind: 'uuid' },
  },
  interaction: {
    type: { kind: 'enum', values: ['email', 'call', 'meeting', 'note', 'other'] },
    dateTime: { kind: 'dateTime' },
    channel: short(100),
    direction: { kind: 'enum', values: ['inbound', 'outbound'] },
    summary: short(10_000),
    contactId: { kind: 'uuid' },
    accountId: { kind: 'uuid' },
    opportunityId: { kind: 'uuid' },
    taskId: { kind: 'uuid' },
    responsibleUserId: { kind: 'uuid' },
  },
};

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function checkLink(value: unknown, index: number, details: FieldError[]): void {
  if (!isPlainObject(value)) {
    details.push({ field: `accountLinks[${index}]`, message: 'Each link must be an object.' });
    return;
  }
  const extra = Object.keys(value).filter(
    (key) => key !== 'accountId' && key !== 'primary' && key !== 'role',
  );
  if (extra.length) {
    details.push({ field: `accountLinks[${index}]`, message: 'Unknown link field.' });
  }
  if (!isUuid(value.accountId)) {
    details.push({
      field: `accountLinks[${index}].accountId`,
      message: 'A valid account id is required.',
    });
  }
  if (value.primary !== undefined && typeof value.primary !== 'boolean') {
    details.push({ field: `accountLinks[${index}].primary`, message: 'Must be a boolean.' });
  }
  if (value.role !== undefined && (typeof value.role !== 'string' || value.role.length > 100)) {
    details.push({ field: `accountLinks[${index}].role`, message: 'Must be a short string.' });
  }
}

export function validateAutomationWriteBody(
  resource: AutomationResourceType,
  raw: unknown,
  options: { update: boolean },
): Record<string, unknown> {
  if (!isAutomationResourceType(resource)) {
    throw errors.notFound('not_found', 'Resource not found.');
  }
  if (!isPlainObject(raw)) {
    throw errors.validation([{ field: 'body', message: 'A JSON object is required.' }]);
  }
  if (Object.keys(raw).length > 64) {
    throw errors.validation([{ field: 'body', message: 'Too many fields.' }]);
  }

  const allowed = new Set<string>(AUTOMATION_WRITE_FIELDS[resource]);
  if (options.update) allowed.add('updatedAt');

  const details: FieldError[] = [];
  for (const key of Object.keys(raw)) {
    if (!allowed.has(key)) details.push({ field: key, message: 'Unknown field.' });
  }
  const spec = SPEC[resource];
  const clean: Record<string, unknown> = {};

  for (const key of Object.keys(raw)) {
    if (!allowed.has(key)) continue;
    if (key === 'updatedAt') {
      const value = raw.updatedAt;
      if (typeof value !== 'string' || Number.isNaN(Date.parse(value))) {
        details.push({ field: 'updatedAt', message: 'A valid timestamp is required.' });
      } else {
        clean.updatedAt = value;
      }
      continue;
    }
    const rule = spec[key];
    if (!rule) continue;
    const value = raw[key];
    if (value === null) {
      details.push({ field: key, message: 'Null is not accepted.' });
      continue;
    }
    if (rule.kind === 'string') {
      if (typeof value !== 'string' || value.length === 0 || value.length > rule.max) {
        details.push({
          field: key,
          message: `Must be a non-empty string up to ${rule.max} characters.`,
        });
      } else {
        clean[key] = value;
      }
    } else if (rule.kind === 'uuid') {
      if (!isUuid(value)) details.push({ field: key, message: 'Must be a valid id.' });
      else clean[key] = value;
    } else if (rule.kind === 'number') {
      if (typeof value !== 'number' || !Number.isFinite(value)) {
        details.push({ field: key, message: 'Must be a number.' });
      } else if (rule.integer && !Number.isSafeInteger(value)) {
        details.push({ field: key, message: 'Must be a safe integer.' });
      } else {
        clean[key] = value;
      }
    } else if (rule.kind === 'boolean') {
      if (typeof value !== 'boolean') details.push({ field: key, message: 'Must be a boolean.' });
      else clean[key] = value;
    } else if (rule.kind === 'date') {
      if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
        details.push({ field: key, message: 'Must be a YYYY-MM-DD date.' });
      } else {
        clean[key] = value;
      }
    } else if (rule.kind === 'dateTime') {
      if (typeof value !== 'string' || Number.isNaN(Date.parse(value))) {
        details.push({ field: key, message: 'Must be an ISO date-time.' });
      } else {
        clean[key] = value;
      }
    } else if (rule.kind === 'enum') {
      if (typeof value !== 'string' || !rule.values.includes(value)) {
        details.push({ field: key, message: `Must be one of: ${rule.values.join(', ')}.` });
      } else {
        clean[key] = value;
      }
    } else {
      if (!Array.isArray(value) || value.length > 50) {
        details.push({ field: key, message: 'Must be an array of at most 50 links.' });
      } else {
        value.forEach((entry, index) => checkLink(entry, index, details));
        clean[key] = value;
      }
    }
  }

  if (!options.update && resource === 'account' && !('name' in clean)) {
    details.push({ field: 'name', message: 'Name is required.' });
  }
  if (!options.update && resource === 'contact') {
    if (!('firstName' in clean))
      details.push({ field: 'firstName', message: 'First name is required.' });
    if (!('lastName' in clean))
      details.push({ field: 'lastName', message: 'Last name is required.' });
  }
  if (!options.update && resource === 'opportunity') {
    if (!('name' in clean)) details.push({ field: 'name', message: 'Name is required.' });
    if (!('accountId' in clean))
      details.push({ field: 'accountId', message: 'Account is required.' });
  }
  if (!options.update && resource === 'task' && !('title' in clean)) {
    details.push({ field: 'title', message: 'Title is required.' });
  }
  if (!options.update && resource === 'interaction') {
    if (!('summary' in clean)) details.push({ field: 'summary', message: 'Summary is required.' });
    if (!('contactId' in clean))
      details.push({ field: 'contactId', message: 'Contact is required.' });
  }
  if (options.update && !('updatedAt' in clean)) {
    details.push({ field: 'updatedAt', message: 'The last-seen updatedAt is required.' });
  }
  if (details.length) throw errors.validation(details);
  return clean;
}

export function validateIdempotencyKey(value: unknown): string {
  if (typeof value !== 'string' || !/^[A-Za-z0-9._:-]{8,128}$/.test(value)) {
    throw errors.validation([
      { field: 'Idempotency-Key', message: 'A key of 8-128 safe characters is required.' },
    ]);
  }
  return value;
}

export function assertUuidParam(value: string, name = 'resource'): string {
  if (!isUuid(value)) throw errors.notFound('not_found', `${name} not found.`);
  return value;
}
