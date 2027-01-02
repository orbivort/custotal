// Accounts: CRUD, soft delete, contact links with primary flag (FR-CM-02/03),
// and the account detail payload (account + linked contacts + opportunities).
import { prisma } from '../db.ts';
import { errors } from '../lib/errors.ts';
import { recordAudit } from '../lib/audit.ts';
import { assertNoConflict, optionalString } from '../lib/validation.ts';
import { toAccount, toContact, toOpportunity } from '../serializers.ts';
import { emitAutomationEvent } from './automation-event-service.ts';
import {
  ACCOUNT_FORBIDDEN,
  assertCanAssignOwner,
  assertCanMutateContact,
  assertCanMutateOwned,
} from '../lib/ownership.ts';
import type { User } from '@custotal/contracts/domain';

export interface AccountListParams {
  q?: string;
  owner?: string;
  /** First-letter filter on the account name (single A-Z character). */
  letter?: string;
  /** 'name' | 'name_desc' sort on account name; anything else sorts by updatedAt desc. */
  sort?: string;
  page?: number;
  pageSize?: number;
}

/** Builds the ORDER BY for the accounts list (FR-CM-05: name/modified sort). */
function accountOrderBy(sort?: string) {
  if (sort === 'name') return [{ name: 'asc' as const }, { updatedAt: 'desc' as const }];
  if (sort === 'name_desc') return [{ name: 'desc' as const }, { updatedAt: 'desc' as const }];
  if (sort === 'updated') return [{ updatedAt: 'asc' as const }];
  return [{ updatedAt: 'desc' as const }];
}

export async function listAccounts(params: AccountListParams) {
  const page = Number.isFinite(params.page) ? Math.max(1, Math.trunc(params.page ?? 1)) : 1;
  const pageSize = Number.isFinite(params.pageSize)
    ? Math.min(100, Math.max(1, Math.trunc(params.pageSize ?? 25)))
    : 25;
  const q = optionalString(params.q)?.toLowerCase();
  const owner = optionalString(params.owner);
  // FR-CM-05 first-letter filter: only a single A-Z character applies.
  const letter = optionalString(params.letter)?.trim();
  const letterMatch = letter && /^[a-z]$/i.test(letter) ? letter.toUpperCase() : null;

  const where = {
    deletedAt: null,
    ...(q
      ? {
          OR: [
            { name: { contains: q, mode: 'insensitive' as const } },
            { industry: { contains: q, mode: 'insensitive' as const } },
            { website: { contains: q, mode: 'insensitive' as const } },
          ],
        }
      : {}),
    ...(letterMatch ? { name: { startsWith: letterMatch, mode: 'insensitive' as const } } : {}),
    ...(owner ? { ownerId: owner } : {}),
  };

  const [total, rows] = await Promise.all([
    prisma.account.count({ where }),
    prisma.account.findMany({
      where,
      orderBy: accountOrderBy(params.sort),
      skip: (page - 1) * pageSize,
      take: pageSize,
    }),
  ]);
  return { items: rows.map(toAccount), total, page, pageSize };
}

async function getAccountRow(id: string) {
  const row = await prisma.account.findFirst({ where: { id, deletedAt: null } });
  if (!row) throw errors.notFound('not_found', 'Account not found.');
  return row;
}

export async function getAccount(id: string) {
  const row = await getAccountRow(id);
  const [contacts, opportunities] = await Promise.all([
    prisma.contact.findMany({
      where: { deletedAt: null, accountLinks: { some: { accountId: id } } },
      include: { accountLinks: true },
    }),
    prisma.opportunity.findMany({ where: { accountId: id, deletedAt: null } }),
  ]);
  return {
    account: toAccount(row),
    contacts: contacts.map((c) => ({
      ...toContact(c),
      link: c.accountLinks.find((l) => l.accountId === id) ?? null,
    })),
    opportunities: opportunities.map(toOpportunity),
  };
}

export async function createAccount(
  body: {
    name?: unknown;
    industry?: unknown;
    website?: unknown;
    phone?: unknown;
    billingAddress?: unknown;
    notes?: unknown;
    ownerId?: unknown;
  },
  actor: User,
) {
  const name = optionalString(body.name);
  if (!name) {
    throw errors.validation([{ field: 'name', message: 'Account name is required.' }]);
  }
  const ownerId = optionalString(body.ownerId) ?? actor.id;
  assertCanAssignOwner(actor, ownerId);
  const now = new Date();
  const row = await prisma.$transaction(async (tx) => {
    const created = await tx.account.create({
      data: {
        name,
        industry: optionalString(body.industry) ?? null,
        website: optionalString(body.website) ?? null,
        phone: optionalString(body.phone) ?? null,
        billingAddress: optionalString(body.billingAddress) ?? null,
        notes: optionalString(body.notes) ?? null,
        ownerId,
        createdBy: actor.id,
        updatedBy: actor.id,
        createdAt: now,
        updatedAt: now,
      },
    });
    await recordAudit(tx, {
      action: 'create',
      entity: 'account',
      entityId: created.id,
      after: toAccount(created),
    });
    await emitAutomationEvent(tx, {
      type: 'account.created',
      resourceType: 'account',
      resourceId: created.id,
    });
    return created;
  });
  return toAccount(row);
}

export async function updateAccount(
  id: string,
  body: Partial<Record<string, unknown>> & { updatedAt?: string },
  actor: User,
) {
  const existing = await getAccountRow(id);
  // Authorization first: a 409 carries the stored record, so it must never reach a
  // caller the mutation guard would reject.
  assertCanMutateOwned(actor, [existing.ownerId], ACCOUNT_FORBIDDEN);
  assertNoConflict(body.updatedAt, existing.updatedAt, () => toAccount(existing));
  const ownerId = optionalString(body.ownerId) ?? existing.ownerId;
  assertCanAssignOwner(actor, ownerId);

  const now = new Date();
  const row = await prisma.$transaction(async (tx) => {
    const updated = await tx.account.update({
      where: { id },
      data: {
        name: optionalString(body.name) ?? existing.name,
        industry: optionalString(body.industry) ?? existing.industry,
        website: optionalString(body.website) ?? existing.website,
        phone: optionalString(body.phone) ?? existing.phone,
        billingAddress: optionalString(body.billingAddress) ?? existing.billingAddress,
        notes: optionalString(body.notes) ?? existing.notes,
        ownerId,
        updatedBy: actor.id,
        updatedAt: now,
      },
    });
    await recordAudit(tx, {
      action: 'update',
      entity: 'account',
      entityId: id,
      before: toAccount(existing),
      after: toAccount(updated),
    });
    await emitAutomationEvent(tx, {
      type: 'account.updated',
      resourceType: 'account',
      resourceId: id,
    });
    return updated;
  });
  return toAccount(row);
}

export async function softDeleteAccount(id: string, actor: User): Promise<void> {
  const existing = await getAccountRow(id);
  assertCanMutateOwned(actor, [existing.ownerId], ACCOUNT_FORBIDDEN);
  const deletedAt = new Date();
  await prisma.$transaction(async (tx) => {
    const updated = await tx.account.update({ where: { id }, data: { deletedAt } });
    await recordAudit(tx, {
      action: 'delete',
      entity: 'account',
      entityId: id,
      before: toAccount(existing),
      after: toAccount(updated),
    });
  });
}

async function getLiveContact(contactId: string) {
  const contact = await prisma.contact.findFirst({
    where: { id: contactId, deletedAt: null },
    // Nested account owners let the link endpoints apply the account guard to the
    // contact as well, so a rep cannot attach someone else's contact and inherit
    // edit rights through it (FR-CC-02).
    include: {
      accountLinks: { include: { account: { select: { ownerId: true, deletedAt: true } } } },
    },
  });
  if (!contact) throw errors.notFound('not_found', 'Contact not found.');
  return contact;
}

export async function addAccountLink(
  accountId: string,
  body: { contactId?: unknown; primary?: unknown; role?: unknown },
  actor: User,
) {
  const account = await getAccountRow(accountId);
  assertCanMutateOwned(actor, [account.ownerId], ACCOUNT_FORBIDDEN);
  const contactId = optionalString(body.contactId);
  if (!contactId)
    throw errors.validation([{ field: 'contactId', message: 'A contact is required.' }]);
  const contact = await getLiveContact(contactId);
  assertCanMutateContact(actor, contact);

  const existingLink = contact.accountLinks.find((l) => l.accountId === accountId);
  const now = new Date();
  const updated = await prisma.$transaction(async (tx) => {
    if (existingLink) {
      await tx.contactAccountLink.update({
        where: { contactId_accountId: { contactId, accountId } },
        data: {
          primary: typeof body.primary === 'boolean' ? body.primary : existingLink.primary,
          role: optionalString(body.role) ?? existingLink.role,
        },
      });
    } else {
      await tx.contactAccountLink.create({
        data: {
          contactId,
          accountId,
          primary: body.primary === true,
          role: optionalString(body.role) ?? '',
        },
      });
    }
    await tx.contact.update({
      where: { id: contactId },
      data: { updatedAt: now, updatedBy: actor.id },
    });
    const row = await tx.contact.findFirst({
      where: { id: contactId, deletedAt: null },
      include: { accountLinks: true },
    });
    if (!row) throw errors.notFound('not_found', 'Contact not found.');
    await recordAudit(tx, {
      action: 'link_add',
      entity: 'contact',
      entityId: contactId,
      before: toContact(contact),
      after: toContact(row),
    });
    await emitAutomationEvent(tx, {
      type: 'contact.updated',
      resourceType: 'contact',
      resourceId: contactId,
    });
    return row;
  });
  return toContact(updated);
}

export async function removeAccountLink(accountId: string, contactId: string, actor: User) {
  const account = await getAccountRow(accountId);
  assertCanMutateOwned(actor, [account.ownerId], ACCOUNT_FORBIDDEN);
  const contact = await getLiveContact(contactId);
  assertCanMutateContact(actor, contact);
  const now = new Date();
  const updated = await prisma.$transaction(async (tx) => {
    await tx.contactAccountLink.deleteMany({ where: { contactId, accountId } });
    await tx.contact.update({
      where: { id: contact.id },
      data: { updatedAt: now, updatedBy: actor.id },
    });
    const row = await tx.contact.findFirst({
      where: { id: contactId, deletedAt: null },
      include: { accountLinks: true },
    });
    if (!row) throw errors.notFound('not_found', 'Contact not found.');
    await recordAudit(tx, {
      action: 'link_remove',
      entity: 'contact',
      entityId: contactId,
      before: toContact(contact),
      after: toContact(row),
    });
    await emitAutomationEvent(tx, {
      type: 'contact.updated',
      resourceType: 'contact',
      resourceId: contactId,
    });
    return row;
  });
  return toContact(updated);
}
