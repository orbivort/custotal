// Single source of truth for the custody export.
//
// The registry names every table, its columns (in CSV order), the restore order,
// and the soft-delete column. `schema.json`, the CSV headers, the manifest and
// the round-trip test loader all derive from this file, so they cannot drift
// independently. Sessions and password-reset tokens are deliberately absent:
// they are ephemeral credentials, not customer data, and the archive is meant to
// be handed to an auditor without transferring live login material.
import { prisma } from '../db.ts';
import type { Prisma } from '../generated/prisma/client.ts';
import type { CustodyExportExclusion } from '@custotal/contracts/domain';

export type ExportColumnType =
  'uuid' | 'text' | 'timestamp' | 'date' | 'integer' | 'boolean' | 'json';

export interface ExportColumn {
  name: string;
  type: ExportColumnType;
  nullable: boolean;
}

export interface ExportEntity {
  /** Stable machine key; also the file stem under `entities/`. */
  key: string;
  /** Prisma model name, equal to the quoted PostgreSQL table name. */
  table: string;
  label: string;
  /** 1-based position in the foreign-key-safe restore order. */
  restoreOrder: number;
  columns: ExportColumn[];
  /** Column that marks a soft delete, when the table has one. */
  deletedColumn?: string;
  /** Keyset batch in ascending `id` order. */
  fetchBatch: (cursor: string | null, take: number) => Promise<Record<string, unknown>[]>;
}

/** Rows per query. Caps memory to one batch plus the deflate buffers. */
export const EXPORT_BATCH_SIZE = 500;

/** Tables left out on purpose, with the reason the admin page shows. */
export const EXCLUDED_TABLES: readonly CustodyExportExclusion[] = [
  {
    table: 'Session',
    reason: 'Live sign-in sessions. A restored instance asks everyone to sign in again.',
  },
  {
    table: 'PasswordResetToken',
    reason: 'Short-lived reset and invitation tokens; they must never leave the database.',
  },
  {
    table: 'AutomationClientSecret',
    reason: 'Automation credential digests; they must never leave the database.',
  },
  {
    table: 'AutomationAccessToken',
    reason: 'Short-lived automation bearer tokens; they must never leave the database.',
  },
  {
    table: 'AutomationWebhook',
    reason: 'Encrypted webhook destinations and signing secrets.',
  },
  {
    table: 'AutomationEvent',
    reason: 'Transient integration queue rows.',
  },
  {
    table: 'AutomationDelivery',
    reason: 'Transient webhook delivery state.',
  },
  {
    table: 'AutomationClient',
    reason: 'Integration configuration; restore it through the admin API, not a custody archive.',
  },
];

interface ColumnTypeSpec {
  uuid?: readonly string[];
  timestamp?: readonly string[];
  date?: readonly string[];
  integer?: readonly string[];
  boolean?: readonly string[];
  json?: readonly string[];
  nullable?: readonly string[];
}

function typeOf(name: string, spec: ColumnTypeSpec): ExportColumnType {
  const inList = (list: readonly string[] | undefined): boolean => list?.includes(name) ?? false;
  if (inList(spec.uuid)) return 'uuid';
  if (inList(spec.timestamp)) return 'timestamp';
  if (inList(spec.date)) return 'date';
  if (inList(spec.integer)) return 'integer';
  if (inList(spec.boolean)) return 'boolean';
  if (inList(spec.json)) return 'json';
  return 'text';
}

/**
 * Column names and order come from the Prisma `select` (the same projection the
 * query uses); types and nullability come from the compact spec beside it.
 */
function describeColumns(select: object, spec: ColumnTypeSpec): ExportColumn[] {
  return Object.keys(select).map((name) => ({
    name,
    type: typeOf(name, spec),
    nullable: spec.nullable?.includes(name) ?? false,
  }));
}

/** Structural view of a Prisma delegate, kept free of the generated overloads. */
interface BatchDelegate {
  findMany(args: {
    select: Record<string, true>;
    orderBy: { id: 'asc' };
    take: number;
    cursor?: { id: string };
    skip?: number;
  }): Promise<unknown[]>;
}

function paged(delegate: BatchDelegate, select: object): ExportEntity['fetchBatch'] {
  const projection = select as Record<string, true>;
  return async (cursor, take) => {
    const rows = await delegate.findMany({
      select: projection,
      orderBy: { id: 'asc' },
      take,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    });
    // A plain object per row: keeps the payload out of Prisma's deep generics.
    return rows.map((row) => ({ ...(row as Record<string, unknown>) }));
  };
}

const userSelect = {
  id: true,
  name: true,
  email: true,
  role: true,
  passwordHash: true,
  mustChangePassword: true,
  passwordChangedAt: true,
  createdAt: true,
  updatedAt: true,
} satisfies Prisma.UserSelect;

const stageSelect = {
  id: true,
  name: true,
  order: true,
  winProbability: true,
  classification: true,
} satisfies Prisma.StageSelect;

const accountSelect = {
  id: true,
  name: true,
  industry: true,
  website: true,
  phone: true,
  billingAddress: true,
  ownerId: true,
  notes: true,
  createdAt: true,
  createdBy: true,
  updatedAt: true,
  updatedBy: true,
  deletedAt: true,
} satisfies Prisma.AccountSelect;

const contactSelect = {
  id: true,
  firstName: true,
  lastName: true,
  email: true,
  phone: true,
  jobTitle: true,
  company: true,
  address: true,
  notes: true,
  status: true,
  createdAt: true,
  createdBy: true,
  updatedAt: true,
  updatedBy: true,
  deletedAt: true,
} satisfies Prisma.ContactSelect;

const contactAccountLinkSelect = {
  id: true,
  contactId: true,
  accountId: true,
  primary: true,
  role: true,
} satisfies Prisma.ContactAccountLinkSelect;

const opportunitySelect = {
  id: true,
  name: true,
  contactId: true,
  accountId: true,
  valueMinor: true,
  currency: true,
  expectedCloseDate: true,
  stageId: true,
  probability: true,
  probabilityManual: true,
  ownerId: true,
  description: true,
  lossReason: true,
  closedAt: true,
  closedBy: true,
  createdAt: true,
  createdBy: true,
  updatedAt: true,
  updatedBy: true,
  deletedAt: true,
} satisfies Prisma.OpportunitySelect;

const stageHistorySelect = {
  id: true,
  opportunityId: true,
  fromStageId: true,
  toStageId: true,
  userId: true,
  timestamp: true,
} satisfies Prisma.StageHistorySelect;

const taskSelect = {
  id: true,
  title: true,
  description: true,
  dueDate: true,
  priority: true,
  status: true,
  assigneeId: true,
  contactId: true,
  accountId: true,
  opportunityId: true,
  completedAt: true,
  completedBy: true,
  deletedAt: true,
  createdAt: true,
  createdBy: true,
  updatedAt: true,
  updatedBy: true,
} satisfies Prisma.TaskSelect;

const taskCompletionSelect = {
  id: true,
  taskId: true,
  completedAt: true,
  completedBy: true,
} satisfies Prisma.TaskCompletionSelect;

const interactionSelect = {
  id: true,
  type: true,
  dateTime: true,
  channel: true,
  direction: true,
  summary: true,
  contactId: true,
  accountId: true,
  opportunityId: true,
  taskId: true,
  responsibleUserId: true,
  createdAt: true,
  createdBy: true,
  updatedAt: true,
  updatedBy: true,
  deletedAt: true,
} satisfies Prisma.InteractionSelect;

const importTemplateSelect = {
  id: true,
  entity: true,
  name: true,
  mapping: true,
  ownerColumn: true,
  createdAt: true,
  updatedAt: true,
} satisfies Prisma.ImportMappingTemplateSelect;

const auditEventSelect = {
  id: true,
  timestamp: true,
  actorId: true,
  actorName: true,
  actorEmail: true,
  actorType: true,
  credentialId: true,
  action: true,
  entity: true,
  entityId: true,
  before: true,
  after: true,
  requestId: true,
  ip: true,
  idempotencyKey: true,
  idempotencyRequestHash: true,
} satisfies Prisma.AuditEventSelect;

/**
 * Restore order is a foreign-key topological sort, not alphabetical: a row can
 * only be inserted after everything it references. Stage before Opportunity,
 * User before every actor column, and AuditEvent last because it references
 * nothing but is referenced by nothing.
 */
export const EXPORT_ENTITIES: readonly ExportEntity[] = [
  {
    key: 'stage',
    table: 'Stage',
    label: 'Pipeline stages',
    restoreOrder: 1,
    columns: describeColumns(stageSelect, {
      uuid: ['id'],
      integer: ['order', 'winProbability'],
    }),
    fetchBatch: paged(prisma.stage as unknown as BatchDelegate, stageSelect),
  },
  {
    key: 'user',
    table: 'User',
    label: 'Users',
    restoreOrder: 2,
    columns: describeColumns(userSelect, {
      uuid: ['id'],
      timestamp: ['passwordChangedAt', 'createdAt', 'updatedAt'],
      boolean: ['mustChangePassword'],
    }),
    fetchBatch: paged(prisma.user as unknown as BatchDelegate, userSelect),
  },
  {
    key: 'account',
    table: 'Account',
    label: 'Accounts',
    restoreOrder: 3,
    columns: describeColumns(accountSelect, {
      uuid: ['id', 'ownerId', 'createdBy', 'updatedBy'],
      timestamp: ['createdAt', 'updatedAt', 'deletedAt'],
      nullable: ['industry', 'website', 'phone', 'billingAddress', 'notes', 'deletedAt'],
    }),
    deletedColumn: 'deletedAt',
    fetchBatch: paged(prisma.account as unknown as BatchDelegate, accountSelect),
  },
  {
    key: 'contact',
    table: 'Contact',
    label: 'Contacts',
    restoreOrder: 4,
    columns: describeColumns(contactSelect, {
      uuid: ['id', 'createdBy', 'updatedBy'],
      timestamp: ['createdAt', 'updatedAt', 'deletedAt'],
      nullable: ['email', 'phone', 'jobTitle', 'company', 'address', 'notes', 'deletedAt'],
    }),
    deletedColumn: 'deletedAt',
    fetchBatch: paged(prisma.contact as unknown as BatchDelegate, contactSelect),
  },
  {
    key: 'contact-account-link',
    table: 'ContactAccountLink',
    label: 'Contact–account links',
    restoreOrder: 5,
    columns: describeColumns(contactAccountLinkSelect, {
      uuid: ['id', 'contactId', 'accountId'],
      boolean: ['primary'],
    }),
    fetchBatch: paged(
      prisma.contactAccountLink as unknown as BatchDelegate,
      contactAccountLinkSelect,
    ),
  },
  {
    key: 'opportunity',
    table: 'Opportunity',
    label: 'Opportunities',
    restoreOrder: 6,
    columns: describeColumns(opportunitySelect, {
      uuid: [
        'id',
        'contactId',
        'accountId',
        'stageId',
        'ownerId',
        'closedBy',
        'createdBy',
        'updatedBy',
      ],
      date: ['expectedCloseDate'],
      timestamp: ['closedAt', 'createdAt', 'updatedAt', 'deletedAt'],
      integer: ['valueMinor', 'probability'],
      boolean: ['probabilityManual'],
      nullable: ['contactId', 'description', 'lossReason', 'closedAt', 'closedBy', 'deletedAt'],
    }),
    deletedColumn: 'deletedAt',
    fetchBatch: paged(prisma.opportunity as unknown as BatchDelegate, opportunitySelect),
  },
  {
    key: 'task',
    table: 'Task',
    label: 'Tasks',
    restoreOrder: 7,
    columns: describeColumns(taskSelect, {
      uuid: [
        'id',
        'assigneeId',
        'contactId',
        'accountId',
        'opportunityId',
        'completedBy',
        'createdBy',
        'updatedBy',
      ],
      date: ['dueDate'],
      timestamp: ['completedAt', 'deletedAt', 'createdAt', 'updatedAt'],
      nullable: [
        'description',
        'dueDate',
        'contactId',
        'accountId',
        'opportunityId',
        'completedAt',
        'completedBy',
        'deletedAt',
      ],
    }),
    deletedColumn: 'deletedAt',
    fetchBatch: paged(prisma.task as unknown as BatchDelegate, taskSelect),
  },
  {
    key: 'task-completion',
    table: 'TaskCompletion',
    label: 'Task completion history',
    restoreOrder: 8,
    columns: describeColumns(taskCompletionSelect, {
      uuid: ['id', 'taskId', 'completedBy'],
      timestamp: ['completedAt'],
    }),
    fetchBatch: paged(prisma.taskCompletion as unknown as BatchDelegate, taskCompletionSelect),
  },
  {
    key: 'interaction',
    table: 'Interaction',
    label: 'Interactions',
    restoreOrder: 9,
    columns: describeColumns(interactionSelect, {
      uuid: [
        'id',
        'contactId',
        'accountId',
        'opportunityId',
        'taskId',
        'responsibleUserId',
        'createdBy',
        'updatedBy',
      ],
      timestamp: ['dateTime', 'createdAt', 'updatedAt', 'deletedAt'],
      nullable: ['channel', 'direction', 'accountId', 'opportunityId', 'taskId', 'deletedAt'],
    }),
    deletedColumn: 'deletedAt',
    fetchBatch: paged(prisma.interaction as unknown as BatchDelegate, interactionSelect),
  },
  {
    key: 'stage-history',
    table: 'StageHistory',
    label: 'Stage history',
    restoreOrder: 10,
    columns: describeColumns(stageHistorySelect, {
      uuid: ['id', 'opportunityId', 'fromStageId', 'toStageId', 'userId'],
      timestamp: ['timestamp'],
      nullable: ['fromStageId'],
    }),
    fetchBatch: paged(prisma.stageHistory as unknown as BatchDelegate, stageHistorySelect),
  },
  {
    key: 'import-mapping-template',
    table: 'ImportMappingTemplate',
    label: 'Import mapping templates',
    restoreOrder: 11,
    columns: describeColumns(importTemplateSelect, {
      uuid: ['id'],
      json: ['mapping'],
      timestamp: ['createdAt', 'updatedAt'],
      nullable: ['ownerColumn'],
    }),
    fetchBatch: paged(
      prisma.importMappingTemplate as unknown as BatchDelegate,
      importTemplateSelect,
    ),
  },
  {
    key: 'audit-event',
    table: 'AuditEvent',
    label: 'Audit trail',
    restoreOrder: 12,
    columns: describeColumns(auditEventSelect, {
      uuid: ['id', 'actorId', 'credentialId'],
      // `entityId` is polymorphic text on purpose (see schema.prisma).
      timestamp: ['timestamp'],
      json: ['before', 'after'],
      nullable: [
        'actorId',
        'actorName',
        'actorEmail',
        'entityId',
        'before',
        'after',
        'requestId',
        'ip',
        'credentialId',
        'idempotencyKey',
        'idempotencyRequestHash',
      ],
    }),
    fetchBatch: paged(prisma.auditEvent as unknown as BatchDelegate, auditEventSelect),
  },
];

/** Path of one entity file inside the archive. */
export function entityFilePath(entity: ExportEntity, format: 'json' | 'csv'): string {
  return `entities/${entity.key}.${format}`;
}
