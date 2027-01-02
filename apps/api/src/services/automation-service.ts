// Automation read/write service.
//
// Writes delegate to the existing domain services so audit, concurrency and
// ownership rules stay in one place. Reads and access predicates are explicit
// here because the interactive policy makes accounts and contacts team-readable;
// an "assigned" automation client must not inherit that wider visibility.
import type { Account, Contact, Interaction, Opportunity, Task } from '@custotal/contracts/domain';
import {
  isAutomationResourceType,
  type AutomationMeta,
  type AutomationResourceType,
} from '@custotal/contracts/automation';
import type { Prisma } from '../generated/prisma/client.ts';
import { prisma } from '../db.ts';
import { errors } from '../lib/errors.ts';
import { assertUuidParam } from '../lib/automation-validation.ts';
import type { AutomationPrincipal } from '../lib/automation-principal.ts';
import { setRequestIdempotency } from '../lib/request-context.ts';
import { hashToken } from '../lib/tokens.ts';
import { toAccount, toContact, toInteraction, toOpportunity, toTask } from '../serializers.ts';
import * as accountService from './account-service.ts';
import * as contactService from './contact-service.ts';
import * as interactionService from './interaction-service.ts';
import * as opportunityService from './opportunity-service.ts';
import * as taskService from './task-service.ts';

export interface PageQuery {
  page?: number;
  pageSize?: number;
}

function paging(query: PageQuery): { page: number; pageSize: number; skip: number; take: number } {
  const page = query.page ?? 1;
  const pageSize = query.pageSize ?? 25;
  if (!Number.isInteger(page) || page < 1) {
    throw errors.validation([{ field: 'page', message: 'Must be a positive integer.' }]);
  }
  if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > 100) {
    throw errors.validation([{ field: 'pageSize', message: 'Must be between 1 and 100.' }]);
  }
  return { page, pageSize, skip: (page - 1) * pageSize, take: pageSize };
}

function isWorkspace(principal: AutomationPrincipal): boolean {
  return principal.accessMode === 'workspace';
}

function contactVisibility(principal: AutomationPrincipal): Prisma.ContactWhereInput {
  if (isWorkspace(principal)) return {};
  return {
    OR: [
      { createdBy: principal.ownerId },
      {
        accountLinks: {
          some: { account: { ownerId: principal.ownerId, deletedAt: null } },
        },
      },
    ],
  };
}

function accountVisibility(principal: AutomationPrincipal): Prisma.AccountWhereInput {
  return isWorkspace(principal) ? {} : { ownerId: principal.ownerId };
}

function opportunityVisibility(principal: AutomationPrincipal): Prisma.OpportunityWhereInput {
  return isWorkspace(principal) ? {} : { ownerId: principal.ownerId };
}

function taskVisibility(principal: AutomationPrincipal): Prisma.TaskWhereInput {
  return isWorkspace(principal) ? {} : { assigneeId: principal.ownerId };
}

function interactionVisibility(principal: AutomationPrincipal): Prisma.InteractionWhereInput {
  return isWorkspace(principal) ? {} : { responsibleUserId: principal.ownerId };
}

function notFound(resource: string) {
  return errors.notFound('not_found', `${resource} not found.`);
}

export async function getAutomationMeta(): Promise<AutomationMeta> {
  const [stages, owners] = await Promise.all([
    prisma.stage.findMany({
      select: { id: true, name: true, order: true, classification: true },
      orderBy: { order: 'asc' },
    }),
    prisma.user.findMany({ select: { id: true, name: true }, orderBy: { name: 'asc' } }),
  ]);
  return { stages, owners };
}

// ---------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------

export async function listAutomationAccounts(
  principal: AutomationPrincipal,
  query: PageQuery & { q?: string; sort?: string },
) {
  const { page, pageSize, skip, take } = paging(query);
  const q = query.q?.trim().toLowerCase();
  const sort = query.sort;
  if (sort !== undefined && !['name', 'name_desc', 'updated'].includes(sort)) {
    throw errors.validation([{ field: 'sort', message: 'Unsupported sort.' }]);
  }
  const where: Prisma.AccountWhereInput = {
    deletedAt: null,
    ...accountVisibility(principal),
    ...(q
      ? {
          OR: [
            { name: { contains: q, mode: 'insensitive' } },
            { industry: { contains: q, mode: 'insensitive' } },
            { website: { contains: q, mode: 'insensitive' } },
          ],
        }
      : {}),
  };
  const orderBy: Prisma.AccountOrderByWithRelationInput[] =
    sort === 'name'
      ? [{ name: 'asc' }, { updatedAt: 'desc' }]
      : sort === 'name_desc'
        ? [{ name: 'desc' }, { updatedAt: 'desc' }]
        : sort === 'updated'
          ? [{ updatedAt: 'asc' }]
          : [{ updatedAt: 'desc' }];
  const [total, rows] = await Promise.all([
    prisma.account.count({ where }),
    prisma.account.findMany({ where, orderBy, skip, take }),
  ]);
  return { items: rows.map(toAccount), total, page, pageSize };
}

export async function getAutomationAccount(
  principal: AutomationPrincipal,
  id: string,
): Promise<Account> {
  assertUuidParam(id);
  const row = await prisma.account.findFirst({
    where: { id, deletedAt: null, ...accountVisibility(principal) },
  });
  if (!row) throw notFound('Account');
  return toAccount(row);
}

export async function listAutomationContacts(
  principal: AutomationPrincipal,
  query: PageQuery & { q?: string; status?: string },
) {
  const { page, pageSize, skip, take } = paging(query);
  const q = query.q?.trim().toLowerCase();
  if (query.status !== undefined && !['active', 'inactive'].includes(query.status)) {
    throw errors.validation([{ field: 'status', message: 'Unsupported status.' }]);
  }
  const and: Prisma.ContactWhereInput[] = [contactVisibility(principal)];
  if (query.status) and.push({ status: query.status });
  if (q) {
    and.push({
      OR: [
        { firstName: { contains: q, mode: 'insensitive' } },
        { lastName: { contains: q, mode: 'insensitive' } },
        { email: { contains: q, mode: 'insensitive' } },
        { company: { contains: q, mode: 'insensitive' } },
      ],
    });
  }
  const where: Prisma.ContactWhereInput = { deletedAt: null, AND: and };
  const [total, rows] = await Promise.all([
    prisma.contact.count({ where }),
    prisma.contact.findMany({
      where,
      orderBy: [{ updatedAt: 'desc' }],
      skip,
      take,
      include: { accountLinks: true },
    }),
  ]);
  return { items: rows.map(toContact), total, page, pageSize };
}

export async function getAutomationContact(
  principal: AutomationPrincipal,
  id: string,
): Promise<Contact> {
  assertUuidParam(id);
  const row = await prisma.contact.findFirst({
    where: { id, deletedAt: null, AND: [contactVisibility(principal)] },
    include: { accountLinks: true },
  });
  if (!row) throw notFound('Contact');
  return toContact(row);
}

export async function listAutomationOpportunities(
  principal: AutomationPrincipal,
  query: PageQuery & { stageId?: string; accountId?: string; contactId?: string },
) {
  const { page, pageSize, skip, take } = paging(query);
  if (query.stageId !== undefined) assertUuidParam(query.stageId, 'stageId');
  if (query.accountId !== undefined) assertUuidParam(query.accountId, 'accountId');
  if (query.contactId !== undefined) assertUuidParam(query.contactId, 'contactId');
  const where: Prisma.OpportunityWhereInput = {
    deletedAt: null,
    ...opportunityVisibility(principal),
    ...(query.stageId ? { stageId: query.stageId } : {}),
    ...(query.accountId ? { accountId: query.accountId } : {}),
    ...(query.contactId ? { contactId: query.contactId } : {}),
  };
  const [total, rows] = await Promise.all([
    prisma.opportunity.count({ where }),
    prisma.opportunity.findMany({
      where,
      orderBy: [{ updatedAt: 'desc' }],
      skip,
      take,
    }),
  ]);
  return { items: rows.map(toOpportunity), total, page, pageSize };
}

export async function getAutomationOpportunity(
  principal: AutomationPrincipal,
  id: string,
): Promise<Opportunity> {
  assertUuidParam(id);
  const row = await prisma.opportunity.findFirst({
    where: { id, deletedAt: null, ...opportunityVisibility(principal) },
  });
  if (!row) throw notFound('Opportunity');
  return toOpportunity(row);
}

export async function listAutomationTasks(
  principal: AutomationPrincipal,
  query: PageQuery & { status?: string; priority?: string; related?: string },
) {
  const { page, pageSize, skip, take } = paging(query);
  if (query.status !== undefined && !['open', 'completed'].includes(query.status)) {
    throw errors.validation([{ field: 'status', message: 'Unsupported status.' }]);
  }
  if (query.priority !== undefined && !['high', 'medium', 'low'].includes(query.priority)) {
    throw errors.validation([{ field: 'priority', message: 'Unsupported priority.' }]);
  }
  const related = query.related;
  if (related !== undefined && !['contact', 'account', 'opportunity', 'none'].includes(related)) {
    throw errors.validation([{ field: 'related', message: 'Unsupported relation filter.' }]);
  }
  const where: Prisma.TaskWhereInput = {
    deletedAt: null,
    ...taskVisibility(principal),
    ...(query.status ? { status: query.status } : {}),
    ...(query.priority ? { priority: query.priority } : {}),
    ...(related === 'contact'
      ? { contactId: { not: null } }
      : related === 'account'
        ? { accountId: { not: null } }
        : related === 'opportunity'
          ? { opportunityId: { not: null } }
          : related === 'none'
            ? { contactId: null, accountId: null, opportunityId: null }
            : {}),
  };
  const [total, rows] = await Promise.all([
    prisma.task.count({ where }),
    prisma.task.findMany({
      where,
      orderBy: [{ updatedAt: 'desc' }],
      skip,
      take,
    }),
  ]);
  return { items: rows.map(toTask), total, page, pageSize };
}

export async function getAutomationTask(principal: AutomationPrincipal, id: string): Promise<Task> {
  assertUuidParam(id);
  const row = await prisma.task.findFirst({
    where: { id, deletedAt: null, ...taskVisibility(principal) },
  });
  if (!row) throw notFound('Task');
  return toTask(row);
}

export async function listAutomationInteractions(
  principal: AutomationPrincipal,
  query: PageQuery & {
    contactId?: string;
    accountId?: string;
    opportunityId?: string;
    taskId?: string;
  },
) {
  const { page, pageSize, skip, take } = paging(query);
  for (const field of ['contactId', 'accountId', 'opportunityId', 'taskId'] as const) {
    if (query[field] !== undefined) assertUuidParam(query[field]!, field);
  }
  const where: Prisma.InteractionWhereInput = {
    deletedAt: null,
    ...interactionVisibility(principal),
    ...(query.contactId ? { contactId: query.contactId } : {}),
    ...(query.accountId ? { accountId: query.accountId } : {}),
    ...(query.opportunityId ? { opportunityId: query.opportunityId } : {}),
    ...(query.taskId ? { taskId: query.taskId } : {}),
  };
  const [total, rows] = await Promise.all([
    prisma.interaction.count({ where }),
    prisma.interaction.findMany({
      where,
      orderBy: [{ dateTime: 'desc' }],
      skip,
      take,
    }),
  ]);
  return { items: rows.map(toInteraction), total, page, pageSize };
}

export async function getAutomationInteraction(
  principal: AutomationPrincipal,
  id: string,
): Promise<Interaction> {
  assertUuidParam(id);
  const row = await prisma.interaction.findFirst({
    where: { id, deletedAt: null, ...interactionVisibility(principal) },
  });
  if (!row) throw notFound('Interaction');
  return toInteraction(row);
}

// ---------------------------------------------------------------------------
// Reference and ownership checks
// ---------------------------------------------------------------------------

async function assertAssignableUser(
  principal: AutomationPrincipal,
  userId: string,
  field: string,
): Promise<void> {
  if (!isWorkspace(principal) && userId !== principal.ownerId) {
    throw errors.validation([{ field, message: "User is outside this client's data scope." }]);
  }
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { id: true } });
  if (!user) throw errors.validation([{ field, message: 'User not found.' }]);
}

async function assertAccountReference(
  principal: AutomationPrincipal,
  id: string,
  field: string,
): Promise<void> {
  const row = await prisma.account.findFirst({
    where: { id, deletedAt: null },
    select: { ownerId: true },
  });
  if (!row || (!isWorkspace(principal) && row.ownerId !== principal.ownerId)) {
    throw errors.validation([{ field, message: "Account not found in this client's data scope." }]);
  }
}

async function assertContactReference(
  principal: AutomationPrincipal,
  id: string,
  field: string,
): Promise<void> {
  const row = await prisma.contact.findFirst({
    where: { id, deletedAt: null },
    include: {
      accountLinks: { include: { account: { select: { ownerId: true, deletedAt: true } } } },
    },
  });
  const visible =
    row &&
    (isWorkspace(principal) ||
      row.createdBy === principal.ownerId ||
      row.accountLinks.some(
        (link) =>
          link.account &&
          link.account.deletedAt === null &&
          link.account.ownerId === principal.ownerId,
      ));
  if (!row || !visible) {
    throw errors.validation([{ field, message: "Contact not found in this client's data scope." }]);
  }
}

async function assertOpportunityReference(
  principal: AutomationPrincipal,
  id: string,
  field: string,
): Promise<void> {
  const row = await prisma.opportunity.findFirst({
    where: { id, deletedAt: null },
    select: { ownerId: true },
  });
  if (!row || (!isWorkspace(principal) && row.ownerId !== principal.ownerId)) {
    throw errors.validation([
      { field, message: "Opportunity not found in this client's data scope." },
    ]);
  }
}

async function assertTaskReference(
  principal: AutomationPrincipal,
  id: string,
  field: string,
): Promise<void> {
  const row = await prisma.task.findFirst({
    where: { id, deletedAt: null },
    select: { assigneeId: true },
  });
  if (!row || (!isWorkspace(principal) && row.assigneeId !== principal.ownerId)) {
    throw errors.validation([{ field, message: "Task not found in this client's data scope." }]);
  }
}

async function validateReferences(
  principal: AutomationPrincipal,
  resource: AutomationResourceType,
  body: Record<string, unknown>,
): Promise<void> {
  if (typeof body.ownerId === 'string')
    await assertAssignableUser(principal, body.ownerId, 'ownerId');
  if (typeof body.assigneeId === 'string') {
    await assertAssignableUser(principal, body.assigneeId, 'assigneeId');
  }
  if (typeof body.responsibleUserId === 'string') {
    await assertAssignableUser(principal, body.responsibleUserId, 'responsibleUserId');
    if (!isWorkspace(principal) && body.responsibleUserId !== principal.ownerId) {
      throw errors.validation([
        { field: 'responsibleUserId', message: 'Must be the client owner.' },
      ]);
    }
  }

  if (typeof body.accountId === 'string') {
    await assertAccountReference(principal, body.accountId, 'accountId');
  }
  if (typeof body.contactId === 'string') {
    await assertContactReference(principal, body.contactId, 'contactId');
  }
  if (typeof body.opportunityId === 'string') {
    await assertOpportunityReference(principal, body.opportunityId, 'opportunityId');
  }
  if (typeof body.taskId === 'string') {
    await assertTaskReference(principal, body.taskId, 'taskId');
  }

  if (resource === 'contact' && Array.isArray(body.accountLinks)) {
    for (const link of body.accountLinks as Array<{ accountId: string }>) {
      await assertAccountReference(principal, link.accountId, 'accountLinks');
    }
  }

  // Creating an interaction on a contact silently attaches its primary account.
  // An assigned client must not write into an account it cannot see.
  if (
    resource === 'interaction' &&
    !isWorkspace(principal) &&
    typeof body.accountId !== 'string' &&
    typeof body.contactId === 'string'
  ) {
    const contact = await prisma.contact.findFirst({
      where: { id: body.contactId, deletedAt: null },
      select: {
        accountLinks: {
          where: { primary: true },
          select: { accountId: true, account: { select: { ownerId: true, deletedAt: true } } },
          take: 1,
        },
      },
    });
    const primary = contact?.accountLinks[0];
    if (
      primary &&
      (primary.account.deletedAt !== null || primary.account.ownerId !== principal.ownerId)
    ) {
      throw errors.validation([
        {
          field: 'accountId',
          message: "Specify an account within this client's data scope.",
        },
      ]);
    }
  }
}

// ---------------------------------------------------------------------------
// Writes
// ---------------------------------------------------------------------------

export async function createAutomationAccount(
  principal: AutomationPrincipal,
  body: Record<string, unknown>,
): Promise<Account> {
  await validateReferences(principal, 'account', body);
  if (!isWorkspace(principal) && body.ownerId !== undefined && body.ownerId !== principal.ownerId) {
    throw errors.validation([{ field: 'ownerId', message: 'Must be the client owner.' }]);
  }
  return accountService.createAccount(
    { ...body, ownerId: body.ownerId ?? principal.ownerId },
    principal.policyUser,
  );
}

export async function updateAutomationAccount(
  principal: AutomationPrincipal,
  id: string,
  body: Record<string, unknown>,
): Promise<Account> {
  if (!isWorkspace(principal) && body.ownerId !== undefined && body.ownerId !== principal.ownerId) {
    throw errors.validation([{ field: 'ownerId', message: 'Must be the client owner.' }]);
  }
  await validateReferences(principal, 'account', body);
  return accountService.updateAccount(assertUuidParam(id), body, principal.policyUser);
}

export async function createAutomationContact(
  principal: AutomationPrincipal,
  body: Record<string, unknown>,
): Promise<Contact> {
  await validateReferences(principal, 'contact', body);
  return contactService.createContact(
    body as Parameters<typeof contactService.createContact>[0],
    principal.policyUser,
  );
}

export async function updateAutomationContact(
  principal: AutomationPrincipal,
  id: string,
  body: Record<string, unknown>,
): Promise<Contact> {
  await validateReferences(principal, 'contact', body);
  return contactService.updateContact(
    assertUuidParam(id),
    body as Parameters<typeof contactService.updateContact>[1],
    principal.policyUser,
  );
}

export async function createAutomationOpportunity(
  principal: AutomationPrincipal,
  body: Record<string, unknown>,
): Promise<Opportunity> {
  await validateReferences(principal, 'opportunity', body);
  if (!isWorkspace(principal) && body.ownerId !== undefined && body.ownerId !== principal.ownerId) {
    throw errors.validation([{ field: 'ownerId', message: 'Must be the client owner.' }]);
  }
  return opportunityService.createOpportunity(
    { ...body, ownerId: body.ownerId ?? principal.ownerId },
    principal.policyUser,
  );
}

export async function updateAutomationOpportunity(
  principal: AutomationPrincipal,
  id: string,
  body: Record<string, unknown>,
): Promise<Opportunity> {
  await validateReferences(principal, 'opportunity', body);
  if (!isWorkspace(principal) && body.ownerId !== undefined && body.ownerId !== principal.ownerId) {
    throw errors.validation([{ field: 'ownerId', message: 'Must be the client owner.' }]);
  }
  return opportunityService.updateOpportunity(assertUuidParam(id), body, principal.policyUser);
}

export async function moveAutomationOpportunityStage(
  principal: AutomationPrincipal,
  id: string,
  body: { toStageId?: unknown; probabilityChoice?: unknown; lossReason?: unknown },
): Promise<Opportunity> {
  const clean: Record<string, unknown> = {};
  for (const key of Object.keys(body)) {
    if (key === 'toStageId') {
      if (typeof body.toStageId !== 'string') {
        throw errors.validation([{ field: 'toStageId', message: 'A stage id is required.' }]);
      }
      clean[key] = assertUuidParam(body.toStageId, 'toStageId');
    } else if (key === 'probabilityChoice') {
      if (!['keep', 'stage'].includes(String(body.probabilityChoice))) {
        throw errors.validation([
          { field: 'probabilityChoice', message: 'Use "keep" or "stage".' },
        ]);
      }
      clean[key] = body.probabilityChoice;
    } else if (key === 'lossReason') {
      if (typeof body.lossReason !== 'string' || body.lossReason.length > 2000) {
        throw errors.validation([{ field: 'lossReason', message: 'Must be a short string.' }]);
      }
      clean[key] = body.lossReason;
    } else {
      throw errors.validation([{ field: key, message: 'Unknown field.' }]);
    }
  }
  if (!clean.toStageId) {
    throw errors.validation([{ field: 'toStageId', message: 'A stage id is required.' }]);
  }
  // Stage visibility is global; ownership is enforced by the domain service.
  return opportunityService.moveOpportunityStage(
    assertUuidParam(id),
    { ...clean, toStageId: clean.toStageId },
    principal.policyUser,
  );
}

export async function createAutomationTask(
  principal: AutomationPrincipal,
  body: Record<string, unknown>,
): Promise<Task> {
  await validateReferences(principal, 'task', body);
  if (
    !isWorkspace(principal) &&
    body.assigneeId !== undefined &&
    body.assigneeId !== principal.ownerId
  ) {
    throw errors.validation([{ field: 'assigneeId', message: 'Must be the client owner.' }]);
  }
  return taskService.createTask(
    { ...body, assigneeId: body.assigneeId ?? principal.ownerId } as Partial<Task>,
    principal.policyUser,
  );
}

export async function updateAutomationTask(
  principal: AutomationPrincipal,
  id: string,
  body: Record<string, unknown>,
): Promise<Task> {
  await validateReferences(principal, 'task', body);
  if (
    !isWorkspace(principal) &&
    body.assigneeId !== undefined &&
    body.assigneeId !== principal.ownerId
  ) {
    throw errors.validation([{ field: 'assigneeId', message: 'Must be the client owner.' }]);
  }
  return taskService.updateTask(assertUuidParam(id), body as Partial<Task>, principal.policyUser);
}

export async function completeAutomationTask(
  principal: AutomationPrincipal,
  id: string,
): Promise<Task> {
  return taskService.completeTask(assertUuidParam(id), principal.policyUser);
}

export async function reopenAutomationTask(
  principal: AutomationPrincipal,
  id: string,
): Promise<Task> {
  return taskService.reopenTask(assertUuidParam(id), principal.policyUser);
}

export async function createAutomationInteraction(
  principal: AutomationPrincipal,
  body: Record<string, unknown>,
): Promise<Interaction> {
  await validateReferences(principal, 'interaction', body);
  if (
    !isWorkspace(principal) &&
    body.responsibleUserId !== undefined &&
    body.responsibleUserId !== principal.ownerId
  ) {
    throw errors.validation([{ field: 'responsibleUserId', message: 'Must be the client owner.' }]);
  }
  return interactionService.createInteraction(
    {
      ...body,
      responsibleUserId: body.responsibleUserId ?? principal.ownerId,
    } as Parameters<typeof interactionService.createInteraction>[0],
    principal.policyUser,
  );
}

export async function updateAutomationInteraction(
  principal: AutomationPrincipal,
  id: string,
  body: Record<string, unknown>,
): Promise<Interaction> {
  await validateReferences(principal, 'interaction', body);
  if (
    !isWorkspace(principal) &&
    body.responsibleUserId !== undefined &&
    body.responsibleUserId !== principal.ownerId
  ) {
    throw errors.validation([{ field: 'responsibleUserId', message: 'Must be the client owner.' }]);
  }
  return interactionService.updateInteraction(
    assertUuidParam(id),
    body as Partial<Interaction>,
    principal.policyUser,
  );
}

// ---------------------------------------------------------------------------
// Idempotency and replay
// ---------------------------------------------------------------------------

export function automationRequestHash(input: {
  method: string;
  path: string;
  body: unknown;
}): string {
  return hashToken(`${input.method}\n${input.path}\n${stableStringify(input.body)}`);
}

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) =>
    a.localeCompare(b),
  );
  return `{${entries.map(([key, entry]) => `${JSON.stringify(key)}:${stableStringify(entry)}`).join(',')}}`;
}

async function lookupIdempotentAudit(
  principal: AutomationPrincipal,
  key: string,
): Promise<{
  entity: string;
  entityId: string | null;
  requestHash: string | null;
} | null> {
  const row = await prisma.auditEvent.findUnique({
    where: {
      actorId_idempotencyKey: { actorId: principal.clientId, idempotencyKey: key },
    },
    select: { entity: true, entityId: true, idempotencyRequestHash: true },
  });
  return row
    ? {
        entity: row.entity,
        entityId: row.entityId,
        requestHash: row.idempotencyRequestHash,
      }
    : null;
}

export async function fetchAutomationResource<T>(
  principal: AutomationPrincipal,
  entity: string,
  id: string,
): Promise<T> {
  if (!isAutomationResourceType(entity)) throw errors.conflict('Unsupported replay resource.');
  switch (entity) {
    case 'account':
      return (await getAutomationAccount(principal, id)) as T;
    case 'contact':
      return (await getAutomationContact(principal, id)) as T;
    case 'opportunity':
      return (await getAutomationOpportunity(principal, id)) as T;
    case 'task':
      return (await getAutomationTask(principal, id)) as T;
    case 'interaction':
      return (await getAutomationInteraction(principal, id)) as T;
  }
}

/**
 * Runs a write with an Idempotency-Key. The audit insert inside the domain
 * transaction carries the unique key, so a concurrent duplicate rolls the whole
 * mutation back and is answered from the winning audit row.
 */
export async function withAutomationIdempotency<T>(input: {
  principal: AutomationPrincipal;
  key: string;
  requestHash: string;
  entity: AutomationResourceType;
  run: () => Promise<T>;
  fetch: (id: string) => Promise<T>;
}): Promise<{ value: T; replayed: boolean }> {
  const replay = async (row: {
    entity: string;
    entityId: string | null;
    requestHash: string | null;
  }): Promise<{ value: T; replayed: boolean }> => {
    if (row.entity !== input.entity || row.requestHash !== input.requestHash) {
      throw errors.conflict('Idempotency key was already used with a different request.');
    }
    if (!row.entityId) throw errors.conflict('Previous request has no replayable resource.');
    return { value: await input.fetch(row.entityId), replayed: true };
  };

  const existing = await lookupIdempotentAudit(input.principal, input.key);
  if (existing) return replay(existing);

  setRequestIdempotency({ key: input.key, requestHash: input.requestHash });
  try {
    const value = await input.run();
    return { value, replayed: false };
  } catch (error) {
    const raced = await lookupIdempotentAudit(input.principal, input.key);
    if (raced) return replay(raced);
    throw error;
  } finally {
    setRequestIdempotency(null);
  }
}
