import { beforeAll, describe, expect, it } from 'vitest';
import { ACCOUNTS, STAGES, USERS } from '../../fixtures/demo-ids.ts';
import { seedDemoWorkspace } from '../../fixtures/demo-workspace.ts';
import { createOpportunity } from '../../factories/opportunity.factory.ts';
import { authedAgent } from '../../support/auth.ts';

describe('reports', () => {
  beforeAll(() => seedDemoWorkspace());

  it('pipeline-by-stage reconciles to the visible opportunity totals', async () => {
    const rep = await authedAgent('alex@example.com');
    const repReport = await rep.get('/api/reports/pipeline').expect(200);
    const repTotal = repReport.body.rows.reduce(
      (s: number, r: { count: number }) => s + r.count,
      0,
    );
    expect(repTotal).toBe(5);

    const manager = await authedAgent('dana@example.com');
    const managerReport = await manager.get('/api/reports/pipeline').expect(200);
    const managerTotal = managerReport.body.rows.reduce(
      (s: number, r: { count: number }) => s + r.count,
      0,
    );
    expect(managerTotal).toBe(7);
    expect(Array.isArray(managerReport.body.rows)).toBe(true);
  });

  it('computes weighted value as value x probability', async () => {
    const agent = await authedAgent('dana@example.com');
    const res = await agent.get('/api/reports/pipeline').expect(200);
    const row = res.body.rows.find((r: { stageId: string }) => r.stageId === STAGES.proposal);
    // seed: Alpha $240,000 at 50% and Echo $730,000 at 50%
    expect(row.weightedValue).toBe(
      Math.round((24000000 * 50) / 100) + Math.round((73000000 * 50) / 100),
    );
  });

  it('win/loss report counts and reasons are correct', async () => {
    const agent = await authedAgent('dana@example.com');
    const res = await agent.get('/api/reports/winloss').expect(200);
    expect(res.body).toMatchObject({ wonCount: 1, lostCount: 1, winRate: 50 });
    expect(res.body.lossReasons).toContainEqual({
      reason: 'Budget reallocated to a competing initiative.',
      count: 1,
    });
  });

  it('respects RBAC scoping for a rep', async () => {
    const agent = await authedAgent('alex@example.com');
    const res = await agent.get('/api/reports/winloss').expect(200);
    // Alex owns both the won (Foxtrot) and the lost (Bravo Pilot) deals.
    expect(res.body).toMatchObject({ wonCount: 1, lostCount: 1 });
  });

  it('reports a deal in the month it was closed, not the month it was forecast (FR-RA-04)', async () => {
    // Closed in March 2020 but forecast for June 2020 — the regression behind
    // GAP-02: the old filter would have counted it in June and missed March.
    const valueMinor = 7_654_321;
    await createOpportunity({
      accountId: ACCOUNTS.acme,
      stageId: STAGES.won,
      ownerId: USERS.alex,
      name: 'March close, June forecast',
      valueMinor,
      probability: 100,
      expectedCloseDate: new Date('2020-06-15T00:00:00.000Z'),
      closedAt: new Date('2020-03-15T10:00:00.000Z'),
      closedBy: USERS.alex,
    });

    const agent = await authedAgent('alex@example.com');

    const march = await agent.get('/api/reports/winloss?from=2020-03-01&to=2020-03-31').expect(200);
    expect(march.body).toMatchObject({ wonCount: 1, lostCount: 0, wonValue: valueMinor });

    const june = await agent.get('/api/reports/winloss?from=2020-06-01&to=2020-06-30').expect(200);
    expect(june.body).toMatchObject({ wonCount: 0, lostCount: 0, wonValue: 0 });
  });
});
