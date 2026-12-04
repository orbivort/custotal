import { beforeAll, describe, expect, it } from 'vitest';
import { ACCOUNTS, CONTACTS, OPPORTUNITIES, USERS } from '../../fixtures/demo-ids.ts';
import { seedDemoWorkspace } from '../../fixtures/demo-workspace.ts';
import { authedAgent } from '../../support/auth.ts';

describe('interactions', () => {
  beforeAll(() => seedDemoWorkspace());

  it('links a contact-only log to the contact primary account (FR-IT-03, AC-05/AC-06)', async () => {
    // Laura is a decision maker at Acme (primary) and a board advisor at
    // Northwind, so the primary link is the one that may be inferred.
    const agent = await authedAgent('alex@example.com');

    const created = await agent
      .post('/api/interactions')
      .send({ contactId: CONTACTS.laura, summary: 'Logged from a deal quick-log' })
      .expect(201);
    expect(created.body).toMatchObject({
      contactId: CONTACTS.laura,
      accountId: ACCOUNTS.acme,
      createdBy: USERS.alex,
    });

    const onAccount = await agent.get(`/api/interactions?accountId=${ACCOUNTS.acme}`).expect(200);
    expect(onAccount.body.items).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: created.body.id })]),
    );
  });

  it('shows one deal-context log on the contact, account and opportunity timelines', async () => {
    // The deal quick-log names the contact and the opportunity and leaves the
    // account to the server, so the derived link is what puts the entry on all
    // three timelines (FR-IT-02, AC-05/AC-06).
    const agent = await authedAgent('alex@example.com');

    const created = await agent
      .post('/api/interactions')
      .send({
        contactId: CONTACTS.laura,
        opportunityId: OPPORTUNITIES.acme,
        type: 'call',
        summary: 'Logged from the deal quick-log without an account',
      })
      .expect(201);
    expect(created.body).toMatchObject({
      contactId: CONTACTS.laura,
      accountId: ACCOUNTS.acme,
      opportunityId: OPPORTUNITIES.acme,
    });

    const onContact = await agent.get(`/api/interactions?contactId=${CONTACTS.laura}`).expect(200);
    const onAccount = await agent.get(`/api/interactions?accountId=${ACCOUNTS.acme}`).expect(200);
    const onDeal = await agent
      .get(`/api/interactions?opportunityId=${OPPORTUNITIES.acme}`)
      .expect(200);

    const containsCreated = [expect.objectContaining({ id: created.body.id })];
    expect(onContact.body.items).toEqual(expect.arrayContaining(containsCreated));
    expect(onAccount.body.items).toEqual(expect.arrayContaining(containsCreated));
    expect(onDeal.body.items).toEqual(expect.arrayContaining(containsCreated));
  });

  it('keeps an explicit account link and the deal reference', async () => {
    const agent = await authedAgent('alex@example.com');

    const res = await agent
      .post('/api/interactions')
      .send({
        contactId: CONTACTS.laura,
        accountId: ACCOUNTS.northwind,
        opportunityId: OPPORTUNITIES.acme,
        summary: 'Explicit account link',
      })
      .expect(201);
    expect(res.body).toMatchObject({
      accountId: ACCOUNTS.northwind,
      opportunityId: OPPORTUNITIES.acme,
    });
  });
});
