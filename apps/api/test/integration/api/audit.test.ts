// Audit-trail integration suite: the custody P0 acceptance behaviour, the
// one-event-per-mutation rule, append-only enforcement, snapshot redaction,
// filters, export and RBAC.
//
// Assertions about the trail read the table directly (`prisma.auditEvent`) so a
// missing row is unambiguous; the HTTP endpoint is exercised on its own for
// filtering, pagination and export.
import request from 'supertest';
import { beforeAll, describe, expect, it } from 'vitest';
import { ACCOUNTS, CONTACTS, OPPORTUNITIES, STAGES, USERS } from '../../fixtures/demo-ids.ts';
import { DEMO_PASSWORD, seedDemoWorkspace } from '../../fixtures/demo-workspace.ts';
import { app } from '../../support/app.ts';
import { authedAgent } from '../../support/auth.ts';
import { prisma } from '../../../src/db.ts';

const CSV_HEADER =
  'timestamp,actorName,actorEmail,actorId,action,entity,entityId,requestId,ip,before,after';

function eventsFor(entityId: string) {
  return prisma.auditEvent.findMany({
    where: { entityId },
    orderBy: [{ timestamp: 'asc' }, { id: 'asc' }],
  });
}

describe('audit trail', () => {
  beforeAll(() => seedDemoWorkspace());

  it('shows a manager edit to an admin with actor, diff, request id and IP', async () => {
    const manager = await authedAgent('dana@example.com');
    const admin = await authedAgent('sam@example.com');

    await manager
      .patch(`/api/contacts/${CONTACTS.laura}`)
      .send({ firstName: 'Laura', lastName: 'Edited By Dana' })
      .expect(200);

    const res = await admin
      .get(`/api/admin/audit?entity=contact&action=update&pageSize=100`)
      .expect(200);
    const event = (res.body.items as Array<Record<string, unknown>>).find(
      (item) => item.entityId === CONTACTS.laura,
    );

    expect(event).toBeDefined();
    expect(event).toMatchObject({
      actorId: USERS.dana,
      actorName: 'Dana Sample',
      action: 'update',
      entity: 'contact',
    });
    expect((event?.before as Record<string, unknown>).lastName).not.toBe('Edited By Dana');
    expect((event?.after as Record<string, unknown>).lastName).toBe('Edited By Dana');
    expect(event?.requestId).toEqual(expect.any(String));
    expect(event?.ip).toEqual(expect.any(String));
    expect(event?.timestamp).toEqual(expect.any(String));
  });

  it('writes exactly one event for a create and never more', async () => {
    const agent = await authedAgent('alex@example.com');
    const created = await agent
      .post('/api/contacts')
      .send({ firstName: 'One', lastName: 'Event', email: 'one.event@example.com' })
      .expect(201);

    const events = await eventsFor(created.body.id);
    expect(events).toHaveLength(1);
    expect(events[0].action).toBe('create');
    expect(events[0].entity).toBe('contact');
    expect(events[0].actorId).toBe(USERS.alex);
  });

  it('records a no-op mutation as zero events', async () => {
    const agent = await authedAgent('alex@example.com');
    const task = await agent
      .post('/api/tasks')
      .send({ title: 'Audit no-op probe', priority: 'medium' })
      .expect(201);

    await agent.post(`/api/tasks/${task.body.id}/complete`).expect(200);
    // Re-completing is idempotent: it changes nothing, so it records nothing.
    await agent.post(`/api/tasks/${task.body.id}/complete`).expect(200);

    const events = await eventsFor(task.body.id);
    expect(events.map((event) => event.action)).toEqual(['create', 'complete']);
  });

  it('records a stage move as one stage_move event with both standings', async () => {
    const agent = await authedAgent('alex@example.com');
    await agent
      .post(`/api/opportunities/${OPPORTUNITIES.acme}/stage`)
      .send({ toStageId: STAGES.negotiation, probabilityChoice: 'default' })
      .expect(200);

    const moves = (await eventsFor(OPPORTUNITIES.acme)).filter(
      (event) => event.action === 'stage_move',
    );
    expect(moves).toHaveLength(1);
    expect((moves[0].before as Record<string, unknown>).stageId).toBe(STAGES.proposal);
    expect((moves[0].after as Record<string, unknown>).stageId).toBe(STAGES.negotiation);
  });

  it('records a refused sign-in against the attempted address and no user id', async () => {
    await request(app)
      .post('/api/auth/login')
      .send({ email: 'nobody@example.com', password: 'not-the-password' })
      .expect(401);

    const event = await prisma.auditEvent.findFirst({
      where: { action: 'login_failed', actorEmail: 'nobody@example.com' },
    });
    expect(event).not.toBeNull();
    expect(event?.actorId).toBeNull();
    expect(event?.entity).toBe('auth');
    expect((event?.after as Record<string, unknown>).reason).toBe('invalid_credentials');
  });

  it('keeps credentials and token digests out of every snapshot', async () => {
    const admin = await authedAgent('sam@example.com');
    await admin
      .patch(`/api/admin/users/${USERS.alex}`)
      .send({ name: 'Alex Sample Renamed' })
      .expect(200);

    const userEvents = await eventsFor(USERS.alex);
    expect(userEvents.length).toBeGreaterThan(0);
    expect(userEvents.some((event) => event.action === 'update')).toBe(true);

    const rows = await prisma.auditEvent.findMany();
    for (const row of rows) {
      const serialized = JSON.stringify(row);
      expect(serialized).not.toContain('passwordHash');
      expect(serialized).not.toContain('tokenHash');
      expect(serialized).not.toContain(DEMO_PASSWORD);
    }
  });

  it('is append-only at the database level', async () => {
    const [first] = await prisma.auditEvent.findMany({ take: 1 });
    expect(first).toBeDefined();

    // Prisma wraps the trigger's exception in its own error type, so the assertion
    // is "the statement is refused" plus "the row is untouched" — which is the
    // guarantee that matters.
    await expect(
      prisma.auditEvent.update({ where: { id: first.id }, data: { action: 'delete' } }),
    ).rejects.toThrow();
    await expect(prisma.auditEvent.delete({ where: { id: first.id } })).rejects.toThrow();

    const after = await prisma.auditEvent.findUnique({ where: { id: first.id } });
    expect(after).toMatchObject({ id: first.id, action: first.action });
  });

  it('filters by actor, entity, action and date, and rejects unknown filters', async () => {
    const admin = await authedAgent('sam@example.com');

    const filtered = await admin
      .get(`/api/admin/audit?entity=contact&action=update&actorId=${USERS.dana}&pageSize=100`)
      .expect(200);
    expect(filtered.body.items.length).toBeGreaterThan(0);
    for (const item of filtered.body.items as Array<Record<string, unknown>>) {
      expect(item.entity).toBe('contact');
      expect(item.action).toBe('update');
      expect(item.actorId).toBe(USERS.dana);
    }

    const future = await admin.get('/api/admin/audit?from=2999-01-01').expect(200);
    expect(future.body.total).toBe(0);

    await admin.get('/api/admin/audit?entity=not-a-thing').expect(400);
    await admin.get('/api/admin/audit?action=not-a-thing').expect(400);
    await admin.get('/api/admin/audit?from=not-a-date').expect(400);
  });

  it('paginates newest first with a stable page size', async () => {
    const admin = await authedAgent('sam@example.com');
    const agent = await authedAgent('alex@example.com');
    await agent
      .post('/api/contacts')
      .send({ firstName: 'Page', lastName: 'One', email: 'page.one@example.com' })
      .expect(201);
    await agent
      .post('/api/contacts')
      .send({ firstName: 'Page', lastName: 'Two', email: 'page.two@example.com' })
      .expect(201);

    const first = await admin
      .get('/api/admin/audit?entity=contact&action=create&page=1&pageSize=2')
      .expect(200);

    expect(first.body.pageSize).toBe(2);
    expect(first.body.items.length).toBeLessThanOrEqual(2);
    expect(first.body.total).toBeGreaterThanOrEqual(2);

    const second = await admin
      .get('/api/admin/audit?entity=contact&action=create&page=2&pageSize=2')
      .expect(200);
    const firstIds = (first.body.items as Array<{ id: string }>).map((item) => item.id);
    const secondIds = (second.body.items as Array<{ id: string }>).map((item) => item.id);
    expect(secondIds.some((id) => firstIds.includes(id))).toBe(false);

    const timestamps = (first.body.items as Array<{ timestamp: string }>).map(
      (item) => item.timestamp,
    );
    expect([...timestamps].sort().reverse()).toEqual(timestamps);
  });

  it('exports the filtered trail as CSV and JSON', async () => {
    const admin = await authedAgent('sam@example.com');

    const csv = await admin.get('/api/admin/audit/export?format=csv&entity=contact').expect(200);
    expect(csv.headers['content-type']).toContain('text/csv');
    expect(csv.headers['content-disposition']).toContain('attachment; filename="custotal-audit-');
    expect(csv.text.split('\r\n')[0]).toBe(CSV_HEADER);
    expect(csv.text).toContain('contact');

    const json = await admin.get('/api/admin/audit/export?format=json&entity=contact').expect(200);
    const payload = JSON.parse(json.text) as { exportedAt: string; events: unknown[] };
    expect(payload.exportedAt).toEqual(expect.any(String));
    expect(payload.events.length).toBeGreaterThan(0);

    await admin.get('/api/admin/audit/export?format=xml').expect(400);
  });

  it('is readable by admins only', async () => {
    const manager = await authedAgent('dana@example.com');
    await manager.get('/api/admin/audit').expect(403);
    await manager.get('/api/admin/audit/export?format=json').expect(403);
    await request(app).get('/api/admin/audit').expect(401);
  });

  it('covers every admin and import mutation with one event each', async () => {
    const admin = await authedAgent('sam@example.com');

    // Stage lifecycle: create, rename, reorder, delete.
    const stage = await admin
      .post('/api/admin/stages')
      .send({ name: 'Audit Probe Stage', winProbability: 40, classification: 'open' })
      .expect(201);
    await admin
      .patch(`/api/admin/stages/${stage.body.id}`)
      .send({ winProbability: 45 })
      .expect(200);

    const stages = await admin.get('/api/meta').expect(200);
    const orderedIds = (stages.body.stages as Array<{ id: string }>).map((item) => item.id);
    await admin.post('/api/admin/stages/reorder').send({ orderedIds }).expect(200);

    await admin.delete(`/api/admin/stages/${stage.body.id}`).expect(200);

    const stageEvents = await eventsFor(stage.body.id);
    expect(stageEvents.map((event) => event.action)).toEqual(['create', 'update', 'delete']);

    const reorder = await prisma.auditEvent.findFirst({
      where: { action: 'reorder', entity: 'stage' },
      orderBy: { timestamp: 'desc' },
    });
    expect(reorder).not.toBeNull();
    expect(reorder?.actorId).toBe(USERS.sam);

    // Import: one summary event for a batch, one event per template change.
    const commit = await admin
      .post('/api/import/commit')
      .send({
        entity: 'contact',
        duplicate: 'skip',
        records: [
          { firstName: 'Bulk', lastName: 'One', email: 'bulk.one@example.com' },
          { firstName: 'Bulk', lastName: 'Two', email: 'bulk.two@example.com' },
        ],
      })
      .expect(200);
    expect(commit.body.created).toBe(2);

    const importEvent = await prisma.auditEvent.findFirst({
      where: { action: 'import', entity: 'import' },
      orderBy: { timestamp: 'desc' },
    });
    expect(importEvent?.after).toMatchObject({ created: 2 });

    const template = await admin
      .post('/api/import/templates')
      .send({ entity: 'contact', name: 'Audit mapping', mapping: { email: 'email' } })
      .expect(201);
    await admin.delete(`/api/import/templates/${template.body.id}`).expect(200);

    const templateEvents = await eventsFor(template.body.id);
    expect(templateEvents.map((event) => event.action)).toEqual(['create', 'delete']);
  });

  it('records a trash restore and a purge, in order', async () => {
    const admin = await authedAgent('sam@example.com');
    const agent = await authedAgent('alex@example.com');

    const created = await agent
      .post('/api/contacts')
      .send({ firstName: 'Trash', lastName: 'Probe', email: 'trash.probe@example.com' })
      .expect(201);
    const id = created.body.id as string;

    await agent.delete(`/api/contacts/${id}`).expect(200);
    await admin.post(`/api/admin/trash/contacts/${id}/restore`).expect(200);
    await agent.delete(`/api/contacts/${id}`).expect(200);
    await admin.delete(`/api/admin/trash/contacts/${id}`).expect(200);

    const events = await eventsFor(id);
    expect(events.map((event) => event.action)).toEqual([
      'create',
      'delete',
      'restore',
      'delete',
      'purge',
    ]);
    expect(events.at(-1)?.actorId).toBe(USERS.sam);
  });

  it('records the account link changes on the contact', async () => {
    const agent = await authedAgent('alex@example.com');
    const contact = await agent
      .post('/api/contacts')
      .send({ firstName: 'Link', lastName: 'Probe', email: 'link.probe@example.com' })
      .expect(201);

    await agent
      .post(`/api/accounts/${ACCOUNTS.acme}/links`)
      .send({ contactId: contact.body.id, primary: true, role: 'Buyer' })
      .expect(200);
    await agent.delete(`/api/accounts/${ACCOUNTS.acme}/links/${contact.body.id}`).expect(200);

    const events = await eventsFor(contact.body.id);
    expect(events.map((event) => event.action)).toEqual(['create', 'link_add', 'link_remove']);
  });
});
