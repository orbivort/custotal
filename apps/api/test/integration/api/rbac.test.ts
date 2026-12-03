import { beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { ACCOUNTS, CONTACTS, USERS } from '../../fixtures/demo-ids.ts';
import { seedDemoWorkspace } from '../../fixtures/demo-workspace.ts';
import { app } from '../../support/app.ts';
import { authedAgent } from '../../support/auth.ts';

describe('RBAC enforcement', () => {
  beforeAll(() => seedDemoWorkspace());

  it('blocks unauthenticated access to protected resources', async () => {
    await request(app).get('/api/contacts').expect(401);
    await request(app).get('/api/opportunities').expect(401);
  });

  it('denies writes for read-only users with 403', async () => {
    const agent = await authedAgent('riley@example.com');
    await agent
      .post('/api/contacts')
      .send({ firstName: 'Read', lastName: 'Only', email: 'ro@x.io' })
      .expect(403);
    await agent.delete(`/api/accounts/${ACCOUNTS.acme}`).expect(403);
  });

  it('allows reps to create contacts', async () => {
    const agent = await authedAgent('alex@example.com');
    const res = await agent
      .post('/api/contacts')
      .send({ firstName: 'Frank', lastName: 'Reader', email: 'frank@x.io' })
      .expect(201);
    expect(res.body.email).toBe('frank@x.io');
  });

  it('scopes opportunities to the owner (rep) but not manager/admin/readonly', async () => {
    const rep = await authedAgent('alex@example.com');
    const manager = await authedAgent('dana@example.com');
    const readonly = await authedAgent('riley@example.com');
    expect((await rep.get('/api/opportunities').expect(200)).body.total).toBe(5);
    expect((await manager.get('/api/opportunities').expect(200)).body.total).toBe(7);
    expect((await readonly.get('/api/opportunities').expect(200)).body.total).toBe(7);
  });

  it('scopes account writes to the owner and keeps manager/admin broad (FR-CC-02)', async () => {
    const alex = await authedAgent('alex@example.com');
    const morgan = await authedAgent('morgan@example.com');
    const manager = await authedAgent('dana@example.com');
    const admin = await authedAgent('sam@example.com');

    // Alpha is owned by alex; morgan may read it but not write it.
    await morgan.patch(`/api/accounts/${ACCOUNTS.acme}`).send({ notes: 'nope' }).expect(403);
    await morgan.delete(`/api/accounts/${ACCOUNTS.acme}`).expect(403);
    await alex.get(`/api/accounts/${ACCOUNTS.acme}`).expect(200);

    const owned = await alex
      .patch(`/api/accounts/${ACCOUNTS.acme}`)
      .send({ notes: 'Owner edit' })
      .expect(200);
    expect(owned.body.notes).toBe('Owner edit');

    await manager.patch(`/api/accounts/${ACCOUNTS.globex}`).send({ notes: 'm' }).expect(200);
    await admin.patch(`/api/accounts/${ACCOUNTS.globex}`).send({ notes: 'a' }).expect(200);
  });

  it('scopes contact writes to the creator or a linked-account owner (FR-CC-02)', async () => {
    const alex = await authedAgent('alex@example.com');
    const morgan = await authedAgent('morgan@example.com');

    // Laura is linked to Alpha (owned by alex); Jonas is linked to Charlie (morgan's).
    await morgan.patch(`/api/contacts/${CONTACTS.laura}`).send({ jobTitle: 'nope' }).expect(403);
    await morgan.delete(`/api/contacts/${CONTACTS.laura}`).expect(403);
    await alex.patch(`/api/contacts/${CONTACTS.laura}`).send({ jobTitle: 'VP Ops' }).expect(200);
    await alex.patch(`/api/contacts/${CONTACTS.jonas}`).send({ jobTitle: 'nope' }).expect(403);
  });

  it('lets a rep edit a contact they created even when it is linked to a colleague account', async () => {
    const morgan = await authedAgent('morgan@example.com');
    const created = await morgan
      .post('/api/contacts')
      .send({
        firstName: 'Own',
        lastName: 'Contact',
        email: 'own.contact@example.com',
        accountLinks: [{ accountId: ACCOUNTS.acme, primary: true }],
      })
      .expect(201);

    await morgan
      .patch(`/api/contacts/${created.body.id}`)
      .send({ jobTitle: 'Creator' })
      .expect(200);
    const alex = await authedAgent('alex@example.com');
    await alex
      .patch(`/api/contacts/${created.body.id}`)
      .send({ jobTitle: 'Account owner' })
      .expect(200);
  });

  it('stops a rep from assigning ownership to another user', async () => {
    const morgan = await authedAgent('morgan@example.com');

    await morgan
      .post('/api/accounts')
      .send({ name: 'Self Owned', ownerId: USERS.alex })
      .expect(403);
    await morgan
      .patch(`/api/accounts/${ACCOUNTS.globex}`)
      .send({ ownerId: USERS.alex })
      .expect(403);
    const still = await morgan.get(`/api/accounts/${ACCOUNTS.globex}`).expect(200);
    expect(still.body.account.ownerId).toBe(USERS.morgan);
  });

  it('blocks the link-based escalation path on account link endpoints', async () => {
    const alex = await authedAgent('alex@example.com');
    const morgan = await authedAgent('morgan@example.com');

    // Morgan owns Charlie but not Laura: linking her would hand him edit rights.
    await morgan
      .post(`/api/accounts/${ACCOUNTS.globex}/links`)
      .send({ contactId: CONTACTS.laura })
      .expect(403);
    // Symmetrically, the Alpha owner cannot attach Morgan's contact.
    await alex
      .post(`/api/accounts/${ACCOUNTS.acme}/links`)
      .send({ contactId: CONTACTS.jonas })
      .expect(403);
  });

  it('reserves admin routes for admins', async () => {
    const rep = await authedAgent('alex@example.com');
    await rep.get('/api/admin/trash').expect(403);
    await rep
      .post('/api/admin/users')
      .send({ name: 'x', email: 'x@x.io', role: 'rep' })
      .expect(403);
    const admin = await authedAgent('sam@example.com');
    const trash = await admin.get('/api/admin/trash').expect(200);
    expect(Array.isArray(trash.body.contacts)).toBe(true);
  });
});
