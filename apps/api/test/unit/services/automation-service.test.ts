// Unit tests for the automation read/write service. Prisma and the interactive
// domain services are mocked at the module boundary; visibility scoping,
// reference checks, write delegation, stage moves and idempotency replay are
// exercised for real. Serializers are real, so wire-shape mapping is covered.
import type { Mock } from 'vitest';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../../src/db.ts', () => ({
  prisma: {
    stage: { findMany: vi.fn() },
    user: { findUnique: vi.fn(), findMany: vi.fn() },
    account: { count: vi.fn(), findMany: vi.fn(), findFirst: vi.fn() },
    contact: { count: vi.fn(), findMany: vi.fn(), findFirst: vi.fn() },
    opportunity: { count: vi.fn(), findMany: vi.fn(), findFirst: vi.fn() },
    task: { count: vi.fn(), findMany: vi.fn(), findFirst: vi.fn() },
    interaction: { count: vi.fn(), findMany: vi.fn(), findFirst: vi.fn() },
    auditEvent: { findUnique: vi.fn() },
  },
}));

vi.mock('../../../src/services/account-service.ts', () => ({
  createAccount: vi.fn(),
  updateAccount: vi.fn(),
}));
vi.mock('../../../src/services/contact-service.ts', () => ({
  createContact: vi.fn(),
  updateContact: vi.fn(),
}));
vi.mock('../../../src/services/opportunity-service.ts', () => ({
  createOpportunity: vi.fn(),
  updateOpportunity: vi.fn(),
  moveOpportunityStage: vi.fn(),
}));
vi.mock('../../../src/services/task-service.ts', () => ({
  createTask: vi.fn(),
  updateTask: vi.fn(),
  completeTask: vi.fn(),
  reopenTask: vi.fn(),
}));
vi.mock('../../../src/services/interaction-service.ts', () => ({
  createInteraction: vi.fn(),
  updateInteraction: vi.fn(),
}));

import { prisma } from '../../../src/db.ts';
import * as accountService from '../../../src/services/account-service.ts';
import * as contactService from '../../../src/services/contact-service.ts';
import * as interactionService from '../../../src/services/interaction-service.ts';
import * as opportunityService from '../../../src/services/opportunity-service.ts';
import * as taskService from '../../../src/services/task-service.ts';
import {
  automationRequestHash,
  completeAutomationTask,
  createAutomationAccount,
  createAutomationContact,
  createAutomationInteraction,
  createAutomationOpportunity,
  createAutomationTask,
  fetchAutomationResource,
  getAutomationAccount,
  getAutomationContact,
  getAutomationMeta,
  getAutomationTask,
  listAutomationAccounts,
  listAutomationContacts,
  listAutomationInteractions,
  listAutomationTasks,
  moveAutomationOpportunityStage,
  reopenAutomationTask,
  updateAutomationAccount,
  updateAutomationContact,
  updateAutomationInteraction,
  updateAutomationOpportunity,
  updateAutomationTask,
  withAutomationIdempotency,
} from '../../../src/services/automation-service.ts';
import type { AutomationPrincipal } from '../../../src/lib/automation-principal.ts';

const db = prisma as unknown as {
  stage: { findMany: Mock };
  user: { findUnique: Mock; findMany: Mock };
  account: { count: Mock; findMany: Mock; findFirst: Mock };
  contact: { count: Mock; findMany: Mock; findFirst: Mock };
  opportunity: { count: Mock; findMany: Mock; findFirst: Mock };
  task: { count: Mock; findMany: Mock; findFirst: Mock };
  interaction: { count: Mock; findMany: Mock; findFirst: Mock };
  auditEvent: { findUnique: Mock };
};

const services = {
  account: accountService as unknown as Record<string, Mock>,
  contact: contactService as unknown as Record<string, Mock>,
  opportunity: opportunityService as unknown as Record<string, Mock>,
  task: taskService as unknown as Record<string, Mock>,
  interaction: interactionService as unknown as Record<string, Mock>,
};

const UUID = '9f6b1e22-3a41-4c8d-8a1b-2c3d4e5f6a7b';
const UUID_OTHER = '1c2d3e4f-5a61-4b8c-9d0e-1f2a3b4c5d6e';
const D = new Date('2026-01-02T08:00:00.000Z');

function principal(overrides: Partial<AutomationPrincipal> = {}): AutomationPrincipal {
  return {
    tokenId: 'token-1',
    clientId: 'client-row-1',
    publicClientId: 'ctc_abc',
    clientName: 'n8n',
    ownerId: 'user-1',
    ownerName: 'Alice',
    accessMode: 'assigned',
    scopes: ['accounts:write'],
    policyUser: { id: 'user-1', name: 'Alice', email: '', role: 'rep', authMethod: 'local' },
    ...overrides,
  };
}

const workspace = () =>
  principal({
    accessMode: 'workspace',
    policyUser: { id: 'user-1', name: 'Alice', email: '', role: 'manager', authMethod: 'local' },
  });

function accountRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'acc-1',
    name: 'Acme',
    industry: null,
    website: null,
    phone: null,
    billingAddress: null,
    ownerId: 'user-1',
    notes: null,
    createdAt: D,
    createdBy: 'user-1',
    updatedAt: D,
    updatedBy: 'user-1',
    deletedAt: null,
    ...overrides,
  };
}

function contactRow(overrides: Record<string, unknown> = {}) {
  const { accountLinks, ...rest } = overrides;
  return {
    id: 'con-1',
    firstName: 'Ada',
    lastName: 'Lovelace',
    email: null,
    phone: null,
    jobTitle: null,
    company: null,
    address: null,
    notes: null,
    status: 'active',
    createdAt: D,
    createdBy: 'user-1',
    updatedAt: D,
    updatedBy: 'user-1',
    deletedAt: null,
    accountLinks: [],
    ...rest,
    ...(accountLinks !== undefined ? { accountLinks } : {}),
  };
}

function taskRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'task-1',
    title: 'Follow up',
    description: null,
    dueDate: null,
    priority: 'high',
    status: 'open',
    assigneeId: 'user-1',
    contactId: null,
    accountId: null,
    opportunityId: null,
    completedAt: null,
    completedBy: null,
    createdAt: D,
    createdBy: 'user-1',
    updatedAt: D,
    updatedBy: 'user-1',
    deletedAt: null,
    ...overrides,
  };
}

function expectRejected(
  run: () => Promise<unknown>,
  status: number,
  match?: string | { field: string },
) {
  return async () => {
    let caught: unknown;
    try {
      await run();
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(Object);
    const apiError = caught as {
      status?: number;
      message?: string;
      details?: Array<{ field: string; message: string }>;
    };
    expect(apiError.status).toBe(status);
    if (typeof match === 'string') expect(apiError.message).toContain(match);
    if (typeof match === 'object') {
      expect(apiError.details?.map((detail) => detail.field)).toContain(match.field);
    }
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  db.account.count.mockResolvedValue(0);
  db.contact.count.mockResolvedValue(0);
  db.opportunity.count.mockResolvedValue(0);
  db.task.count.mockResolvedValue(0);
  db.interaction.count.mockResolvedValue(0);
  db.user.findUnique.mockResolvedValue({ id: 'user-1', name: 'Alice' });
  for (const domain of Object.values(services)) {
    for (const fn of Object.values(domain)) fn.mockResolvedValue({ id: 'written' });
  }
});

describe('getAutomationMeta', () => {
  it('returns stages and owners', async () => {
    db.stage.findMany.mockResolvedValue([
      { id: 'st-1', name: 'New', order: 1, classification: 'open' },
    ]);
    db.user.findMany.mockResolvedValue([{ id: 'user-1', name: 'Alice' }]);
    const meta = await getAutomationMeta();
    expect(meta).toEqual({
      stages: [{ id: 'st-1', name: 'New', order: 1, classification: 'open' }],
      owners: [{ id: 'user-1', name: 'Alice' }],
    });
    expect(db.stage.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ orderBy: { order: 'asc' } }),
    );
  });
});

describe('account reads', () => {
  it('scopes assigned clients to their own accounts', async () => {
    db.account.findMany.mockResolvedValue([accountRow()]);
    const result = await listAutomationAccounts(principal(), { page: 2, pageSize: 50 });

    expect(result).toEqual({
      items: [expect.objectContaining({ id: 'acc-1', name: 'Acme' })],
      total: 0,
      page: 2,
      pageSize: 50,
    });
    expect(db.account.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ deletedAt: null, ownerId: 'user-1' }),
        skip: 50,
        take: 50,
      }),
    );
  });

  it('does not add an owner filter for workspace clients', async () => {
    db.account.findMany.mockResolvedValue([]);
    await listAutomationAccounts(workspace(), {});
    const where = db.account.findMany.mock.lastCall![0].where as Record<string, unknown>;
    expect(where).toEqual({ deletedAt: null });
  });

  it('applies the search term across name, industry and website', async () => {
    db.account.findMany.mockResolvedValue([]);
    await listAutomationAccounts(principal(), { q: 'acme' });
    const where = db.account.findMany.mock.lastCall![0].where as {
      OR: Array<Record<string, unknown>>;
    };
    expect(where.OR).toHaveLength(3);
    expect(where.OR[0]).toEqual({ name: { contains: 'acme', mode: 'insensitive' } });
  });

  it('maps sort values to stable orderings', async () => {
    db.account.findMany.mockResolvedValue([]);
    await listAutomationAccounts(principal(), { sort: 'name' });
    expect(db.account.findMany.mock.lastCall![0].orderBy).toEqual([
      { name: 'asc' },
      { updatedAt: 'desc' },
    ]);

    await listAutomationAccounts(principal(), { sort: 'updated' });
    expect(db.account.findMany.mock.lastCall![0].orderBy).toEqual([{ updatedAt: 'asc' }]);

    await listAutomationAccounts(principal(), {});
    expect(db.account.findMany.mock.lastCall![0].orderBy).toEqual([{ updatedAt: 'desc' }]);
  });

  it('rejects unsupported sort values and bad pagination', async () => {
    await expectRejected(() => listAutomationAccounts(principal(), { sort: 'chaos' }), 400, {
      field: 'sort',
    })();
    await expectRejected(() => listAutomationAccounts(principal(), { page: 0 }), 400)();
    await expectRejected(() => listAutomationAccounts(principal(), { pageSize: 101 }), 400)();
  });

  it('answers 404 for invisible accounts', async () => {
    db.account.findFirst.mockResolvedValue(null);
    await expectRejected(() => getAutomationAccount(principal(), UUID), 404, 'Account not found')();
  });

  it('answers 404 for a non-uuid id without touching the database', async () => {
    await expectRejected(() => getAutomationAccount(principal(), 'abc'), 404)();
    expect(db.account.findFirst).not.toHaveBeenCalled();
  });
});

describe('contact reads', () => {
  it('scopes assigned clients to created or linked contacts', async () => {
    db.contact.findMany.mockResolvedValue([contactRow()]);
    await listAutomationContacts(principal(), { status: 'active', q: 'ada' });
    const where = db.contact.findMany.mock.lastCall![0].where as {
      AND: Array<Record<string, unknown>>;
    };
    expect(where.AND[0]).toEqual({
      OR: [
        { createdBy: 'user-1' },
        { accountLinks: { some: { account: { ownerId: 'user-1', deletedAt: null } } } },
      ],
    });
    expect(where.AND).toContainEqual({ status: 'active' });
    expect(where.AND).toContainEqual({ OR: expect.anything() });
  });

  it('gives workspace clients the team-wide visibility', async () => {
    db.contact.findMany.mockResolvedValue([]);
    await listAutomationContacts(workspace(), {});
    const where = db.contact.findMany.mock.lastCall![0].where as {
      AND: Array<Record<string, unknown>>;
    };
    expect(where.AND[0]).toEqual({});
  });

  it('answers 404 for contacts outside the data scope', async () => {
    db.contact.findFirst.mockResolvedValue(null);
    await expectRejected(() => getAutomationContact(principal(), UUID), 404, 'Contact not found')();
  });
});

describe('task reads', () => {
  it('scopes assigned clients to their own tasks and validates filters', async () => {
    db.task.findMany.mockResolvedValue([taskRow()]);
    await listAutomationTasks(principal(), {
      status: 'open',
      priority: 'high',
      related: 'contact',
    });
    const where = db.task.findMany.mock.lastCall![0].where as Record<string, unknown>;
    expect(where).toMatchObject({
      assigneeId: 'user-1',
      status: 'open',
      priority: 'high',
      contactId: { not: null },
    });

    await expectRejected(() => listAutomationTasks(principal(), { priority: 'urgent' }), 400, {
      field: 'priority',
    })();
    await expectRejected(() => listAutomationTasks(principal(), { status: 'archived' }), 400, {
      field: 'status',
    })();
    await expectRejected(() => listAutomationTasks(principal(), { related: 'galaxy' }), 400, {
      field: 'related',
    })();
  });

  it('filters truly unrelated tasks with related=none', async () => {
    db.task.findMany.mockResolvedValue([]);
    await listAutomationTasks(principal(), { related: 'none' });
    expect(db.task.findMany.mock.lastCall![0].where).toMatchObject({
      contactId: null,
      accountId: null,
      opportunityId: null,
    });
  });

  it('answers 404 for invisible tasks', async () => {
    db.task.findFirst.mockResolvedValue(null);
    await expectRejected(() => getAutomationTask(principal(), UUID), 404, 'Task not found')();
  });
});

describe('interaction reads', () => {
  it('scopes assigned clients to their own interactions and validates ids', async () => {
    db.interaction.findMany.mockResolvedValue([]);
    await listAutomationInteractions(principal(), { contactId: UUID });
    const where = db.interaction.findMany.mock.lastCall![0].where as Record<string, unknown>;
    expect(where).toMatchObject({ responsibleUserId: 'user-1', contactId: UUID });

    await expectRejected(
      () => listAutomationInteractions(principal(), { contactId: 'abc' }),
      404,
    )();
    expect(db.interaction.findMany).toHaveBeenCalledTimes(1);
  });
});

describe('reference validation', () => {
  it('restricts assignees to the client owner for assigned clients', async () => {
    await expectRejected(
      () => createAutomationAccount(principal(), { name: 'Acme', ownerId: 'user-9' }),
      400,
      { field: 'ownerId' },
    )();
  });

  it('rejects unknown users as assignees', async () => {
    db.user.findUnique.mockResolvedValue(null);
    await expectRejected(
      () => createAutomationTask(principal(), { title: 'T', assigneeId: 'user-1' }),
      400,
      { field: 'assigneeId' },
    )();
  });

  it('allows workspace clients to assign anyone valid', async () => {
    db.user.findUnique.mockResolvedValue({ id: 'user-9', name: 'Bob' });
    await createAutomationAccount(workspace(), { name: 'Acme', ownerId: 'user-9' });
    expect(services.account.createAccount).toHaveBeenCalledWith(
      expect.objectContaining({ ownerId: 'user-9' }),
      expect.objectContaining({ role: 'manager' }),
    );
  });

  it("rejects accounts outside the client's data scope", async () => {
    db.account.findFirst.mockResolvedValue({ ownerId: 'user-9' });
    await expectRejected(
      () => createAutomationOpportunity(principal(), { name: 'D', accountId: UUID }),
      400,
      { field: 'accountId' },
    )();
    expect(db.account.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ id: UUID, deletedAt: null }) }),
    );
  });

  it("rejects contacts outside the client's data scope", async () => {
    db.contact.findFirst.mockResolvedValue({
      id: 'con-9',
      createdBy: 'user-9',
      accountLinks: [],
    });
    await expectRejected(
      () => createAutomationInteraction(principal(), { summary: 'S', contactId: UUID }),
      400,
      { field: 'contactId' },
    )();
  });

  it('accepts contacts created by the client owner or linked to owned accounts', async () => {
    db.contact.findFirst.mockResolvedValue({
      id: 'con-1',
      createdBy: 'user-1',
      accountLinks: [],
    });
    await createAutomationInteraction(principal(), { summary: 'S', contactId: UUID });
    expect(services.interaction.createInteraction).toHaveBeenCalled();

    db.contact.findFirst.mockResolvedValue({
      id: 'con-2',
      createdBy: 'user-9',
      accountLinks: [{ account: { ownerId: 'user-1', deletedAt: null } }],
    });
    await createAutomationInteraction(principal(), { summary: 'S', contactId: UUID });
    expect(services.interaction.createInteraction).toHaveBeenCalledTimes(2);
  });

  it("validates every accountLinks entry against the client's data scope", async () => {
    db.account.findFirst.mockResolvedValue({ ownerId: 'user-9' });
    await expectRejected(
      () =>
        createAutomationContact(principal(), {
          firstName: 'Ada',
          lastName: 'L',
          accountLinks: [{ accountId: UUID }],
        }),
      400,
      { field: 'accountLinks' },
    )();
  });

  it("rejects opportunities and tasks outside the client's data scope", async () => {
    db.opportunity.findFirst.mockResolvedValue({ ownerId: 'user-9' });
    await expectRejected(
      () => createAutomationTask(principal(), { title: 'T', opportunityId: UUID }),
      400,
      { field: 'opportunityId' },
    )();

    db.task.findFirst.mockResolvedValue({ assigneeId: 'user-9' });
    await expectRejected(
      () => updateAutomationInteraction(principal(), UUID, { taskId: UUID }),
      400,
      { field: 'taskId' },
    )();
  });

  it('blocks interaction creation that would silently attach a foreign primary account', async () => {
    db.contact.findFirst.mockResolvedValue({
      id: 'con-1',
      createdBy: 'user-1',
      accountLinks: [{ accountId: 'acc-9', account: { ownerId: 'user-9', deletedAt: null } }],
    });
    await expectRejected(
      () => createAutomationInteraction(principal(), { summary: 'S', contactId: UUID }),
      400,
      { field: 'accountId' },
    )();
  });

  it('allows the silent primary-account attach when the account is owned', async () => {
    db.contact.findFirst.mockResolvedValue({
      id: 'con-1',
      createdBy: 'user-1',
      accountLinks: [{ accountId: 'acc-1', account: { ownerId: 'user-1', deletedAt: null } }],
    });
    await createAutomationInteraction(principal(), { summary: 'S', contactId: UUID });
    expect(services.interaction.createInteraction).toHaveBeenCalled();
  });
});

describe('write delegation', () => {
  it('defaults the owner to the client owner and passes the policy user', async () => {
    db.account.findFirst.mockResolvedValue({ ownerId: 'user-1' });
    await createAutomationAccount(principal(), { name: 'Acme' });
    expect(services.account.createAccount).toHaveBeenCalledWith(
      { name: 'Acme', ownerId: 'user-1' },
      principal().policyUser,
    );

    db.account.findFirst.mockResolvedValue({ ownerId: 'user-1' });
    await createAutomationOpportunity(principal(), { name: 'D', accountId: UUID });
    expect(services.opportunity.createOpportunity).toHaveBeenCalledWith(
      expect.objectContaining({ ownerId: 'user-1' }),
      expect.anything(),
    );

    await createAutomationTask(principal(), { title: 'T' });
    expect(services.task.createTask).toHaveBeenCalledWith(
      expect.objectContaining({ assigneeId: 'user-1' }),
      expect.anything(),
    );

    db.contact.findFirst.mockResolvedValue({
      id: 'con-1',
      createdBy: 'user-1',
      accountLinks: [],
    });
    await createAutomationInteraction(principal(), { summary: 'S', contactId: UUID });
    expect(services.interaction.createInteraction).toHaveBeenCalledWith(
      expect.objectContaining({ responsibleUserId: 'user-1' }),
      expect.anything(),
    );
  });

  it('enforces owner/assignee/responsible-user fields for assigned clients', async () => {
    db.user.findUnique.mockResolvedValue({ id: 'user-9', name: 'Bob' });
    await expectRejected(
      () => createAutomationAccount(principal(), { name: 'Acme', ownerId: 'user-9' }),
      400,
      { field: 'ownerId' },
    )();
    await expectRejected(
      () => createAutomationTask(principal(), { title: 'T', assigneeId: 'user-9' }),
      400,
      { field: 'assigneeId' },
    )();
    await expectRejected(
      () =>
        createAutomationInteraction(principal(), {
          summary: 'S',
          contactId: UUID,
          responsibleUserId: 'user-9',
        }),
      400,
      { field: 'responsibleUserId' },
    )();
    await expectRejected(
      () =>
        createAutomationOpportunity(principal(), {
          name: 'D',
          accountId: UUID,
          ownerId: 'user-9',
        }),
      400,
      { field: 'ownerId' },
    )();
  });

  it('delegates updates to the domain services with the policy user', async () => {
    await updateAutomationAccount(principal(), UUID, { name: 'Renamed' });
    expect(services.account.updateAccount).toHaveBeenCalledWith(
      UUID,
      { name: 'Renamed' },
      expect.anything(),
    );

    await updateAutomationContact(principal(), UUID, { notes: 'n' });
    expect(services.contact.updateContact).toHaveBeenCalledWith(
      UUID,
      { notes: 'n' },
      expect.anything(),
    );

    await updateAutomationTask(principal(), UUID, { status: 'completed' });
    expect(services.task.updateTask).toHaveBeenCalledWith(
      UUID,
      { status: 'completed' },
      expect.anything(),
    );

    await updateAutomationOpportunity(principal(), UUID, { description: 'updated' });
    expect(services.opportunity.updateOpportunity).toHaveBeenCalledWith(
      UUID,
      { description: 'updated' },
      expect.anything(),
    );

    await completeAutomationTask(principal(), UUID);
    expect(services.task.completeTask).toHaveBeenCalledWith(UUID, expect.anything());

    await reopenAutomationTask(principal(), UUID);
    expect(services.task.reopenTask).toHaveBeenCalledWith(UUID, expect.anything());
  });
});

describe('moveAutomationOpportunityStage', () => {
  it('requires a stage id and validates its shape', async () => {
    await expectRejected(() => moveAutomationOpportunityStage(principal(), UUID, {}), 400, {
      field: 'toStageId',
    })();
    await expectRejected(
      () => moveAutomationOpportunityStage(principal(), UUID, { toStageId: 'nope' }),
      404,
    )();
    await expectRejected(
      () =>
        moveAutomationOpportunityStage(principal(), UUID, {
          toStageId: UUID,
          probabilityChoice: 'random',
        }),
      400,
      { field: 'probabilityChoice' },
    )();
    await expectRejected(
      () =>
        moveAutomationOpportunityStage(principal(), UUID, {
          toStageId: UUID,
          lossReason: 'x'.repeat(2001),
        }),
      400,
      { field: 'lossReason' },
    )();
    await expectRejected(
      () =>
        moveAutomationOpportunityStage(principal(), UUID, {
          toStageId: UUID,
          surprise: 1,
        } as unknown as { toStageId?: unknown }),
      400,
      { field: 'surprise' },
    )();
  });

  it('delegates the cleaned stage move to the domain service', async () => {
    await moveAutomationOpportunityStage(principal(), UUID, {
      toStageId: UUID_OTHER,
      probabilityChoice: 'stage',
      lossReason: 'price',
    });
    expect(services.opportunity.moveOpportunityStage).toHaveBeenCalledWith(
      UUID,
      { toStageId: UUID_OTHER, probabilityChoice: 'stage', lossReason: 'price' },
      expect.anything(),
    );
  });
});

describe('fetchAutomationResource', () => {
  it('dispatches by resource type', async () => {
    db.account.findFirst.mockResolvedValue(accountRow());
    const account = await fetchAutomationResource(principal(), 'account', UUID);
    expect(account).toMatchObject({ id: 'acc-1' });

    db.task.findFirst.mockResolvedValue(taskRow());
    const task = await fetchAutomationResource(principal(), 'task', UUID);
    expect(task).toMatchObject({ id: 'task-1' });
  });

  it('rejects unsupported resource types', async () => {
    await expectRejected(() => fetchAutomationResource(principal(), 'widget', UUID), 409)();
  });
});

describe('automationRequestHash', () => {
  it('is independent of key order but sensitive to content', () => {
    const first = automationRequestHash({
      method: 'POST',
      path: '/accounts',
      body: { a: 1, b: 2 },
    });
    const reordered = automationRequestHash({
      method: 'POST',
      path: '/accounts',
      body: { b: 2, a: 1 },
    });
    const different = automationRequestHash({
      method: 'POST',
      path: '/accounts',
      body: { a: 1, b: 3 },
    });
    expect(first).toBe(reordered);
    expect(first).not.toBe(different);
  });

  it('separates method and path', () => {
    const post = automationRequestHash({ method: 'POST', path: '/accounts', body: { a: 1 } });
    const patch = automationRequestHash({ method: 'PATCH', path: '/accounts', body: { a: 1 } });
    expect(post).not.toBe(patch);
  });
});

describe('withAutomationIdempotency', () => {
  const key = 'idem-key-1';
  const requestHash = automationRequestHash({ method: 'POST', path: '/accounts', body: { a: 1 } });

  function auditRow(entity = 'account', entityId: string | null = 'acc-1', hash = requestHash) {
    return { entity, entityId, idempotencyRequestHash: hash };
  }

  async function run(input: {
    existing?: ReturnType<typeof auditRow> | null;
    raced?: ReturnType<typeof auditRow> | null;
    failing?: () => Promise<unknown>;
    entity?: string;
    hash?: string;
  }) {
    // A clean queue per scenario: leftover Once values from previous tests
    // would otherwise be consumed first.
    db.auditEvent.findUnique.mockReset();
    db.auditEvent.findUnique
      .mockResolvedValueOnce(input.existing ?? null)
      .mockResolvedValueOnce(input.raced ?? null);
    return withAutomationIdempotency({
      principal: principal(),
      key,
      requestHash: input.hash ?? requestHash,
      entity: (input.entity ?? 'account') as 'account',
      run: input.failing ?? (async () => ({ id: 'fresh' })),
      fetch: async () => ({ id: 'replayed' }),
    });
  }

  it('looks the key up on the acting client', async () => {
    await run({});
    expect(db.auditEvent.findUnique).toHaveBeenCalledWith({
      where: {
        actorId_idempotencyKey: { actorId: 'client-row-1', idempotencyKey: key },
      },
      select: { entity: true, entityId: true, idempotencyRequestHash: true },
    });
  });

  it('replays a matching previous request by fetching the stored resource', async () => {
    const result = await run({ existing: auditRow() });
    expect(result).toEqual({ value: { id: 'replayed' }, replayed: true });
    expect(db.auditEvent.findUnique).toHaveBeenCalledTimes(1);
  });

  it('rejects a key reuse with a different request body', async () => {
    await expectRejected(
      () => run({ existing: auditRow('account', 'acc-1', 'other-hash') }),
      409,
      'different request',
    )();
  });

  it('rejects a key reuse for a different entity', async () => {
    await expectRejected(() => run({ existing: auditRow('contact') }), 409, 'different request')();
  });

  it('rejects a replay when no resource id was recorded', async () => {
    await expectRejected(
      () => run({ existing: auditRow('account', null) }),
      409,
      'no replayable resource',
    )();
  });

  it('executes a fresh request and does not replay', async () => {
    const result = await run({});
    expect(result).toEqual({ value: { id: 'fresh' }, replayed: false });
  });

  it('answers a concurrent duplicate from the winning audit row', async () => {
    const result = await run({
      raced: auditRow(),
      failing: async () => {
        throw new Error('unique constraint violation');
      },
    });
    expect(result).toEqual({ value: { id: 'replayed' }, replayed: true });
  });

  it('rethrows the original error when no race winner exists', async () => {
    const failure = new Error('boom');
    let caught: unknown;
    try {
      await run({
        failing: async () => {
          throw failure;
        },
      });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBe(failure);
  });
});
