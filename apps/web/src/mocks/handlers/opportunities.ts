import { http } from 'msw';
import { env } from '../../config/env';
import type { Opportunity } from '@custotal/contracts/domain';
import { recordAudit } from '../db/audit';
import { getDB, persist } from '../db/store';
import { canEdit, canViewOwnerScoped, err, genId, json, nowISO, requireUser } from './helpers';

function buildOpportunity(body: Partial<Opportunity>, existing?: Opportunity): Opportunity {
  const now = nowISO();
  return {
    id: existing?.id ?? genId('o'),
    name: body.name?.trim() ?? existing?.name ?? '',
    contactId: body.contactId || existing?.contactId || undefined,
    accountId: body.accountId ?? existing?.accountId ?? '',
    valueMinor: body.valueMinor ?? existing?.valueMinor ?? 0,
    currency: body.currency ?? existing?.currency ?? env.defaultCurrency,
    expectedCloseDate: body.expectedCloseDate ?? existing?.expectedCloseDate ?? '',
    stageId: body.stageId ?? existing?.stageId ?? 's-lead',
    probability: body.probability ?? existing?.probability ?? 10,
    probabilityManual: body.probabilityManual ?? existing?.probabilityManual ?? false,
    ownerId: body.ownerId ?? existing?.ownerId ?? requireUser()?.id ?? '',
    description: body.description?.trim() || existing?.description || undefined,
    lossReason: body.lossReason ?? existing?.lossReason,
    // Server-derived only: never taken from the request body.
    closedAt: existing?.closedAt,
    closedBy: existing?.closedBy,
    createdAt: existing?.createdAt ?? now,
    createdBy: existing?.createdBy ?? requireUser()?.id ?? '',
    updatedAt: now,
    updatedBy: requireUser()?.id ?? '',
  };
}

/**
 * Mirror of the API's close-state rule (FR-RA-04): entering a won/lost stage
 * records the instant and actor, moving between closed stages keeps the
 * original close, and reopening clears both.
 */
function applyCloseState(
  opp: Opportunity,
  classification: string | undefined,
  actorId: string,
  now: string,
): void {
  if (classification === 'open') {
    opp.closedAt = undefined;
    opp.closedBy = undefined;
    return;
  }
  opp.closedAt = opp.closedAt ?? now;
  opp.closedBy = opp.closedBy ?? actorId;
}

export const opportunityHandlers = [
  http.get('/api/opportunities', ({ request }) => {
    const user = requireUser();
    if (!user) return err(401, 'unauthorized', 'Authentication required.');
    const params = new URL(request.url).searchParams;
    const owner = params.get('owner') ?? '';
    const stageId = params.get('stage') ?? '';

    const db = getDB();
    let items = db.opportunities.filter((o) => canViewOwnerScoped(user, o.ownerId));
    if (owner) items = items.filter((o) => o.ownerId === owner);
    if (stageId) items = items.filter((o) => o.stageId === stageId);
    return json({ items, total: items.length });
  }),

  http.get('/api/opportunities/:id', ({ params }) => {
    const user = requireUser();
    if (!user) return err(401, 'unauthorized', 'Authentication required.');
    const db = getDB();
    const opp = db.opportunities.find((o) => o.id === params.id);
    if (!opp || !canViewOwnerScoped(user, opp.ownerId)) {
      return err(404, 'not_found', 'Opportunity not found.');
    }
    const history = db.stageHistory
      .filter((h) => h.opportunityId === opp.id)
      .sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime());
    return json({ ...opp, history });
  }),

  http.post('/api/opportunities', async ({ request }) => {
    const user = requireUser();
    if (!user) return err(401, 'unauthorized', 'Authentication required.');
    if (!canEdit(user))
      return err(403, 'forbidden', 'You do not have permission to create opportunities.');
    const body = (await request.json()) as Partial<Opportunity>;
    if (!body.accountId) {
      return err(400, 'validation', 'Account is required.', [
        { field: 'accountId', message: 'Account is required.' },
      ]);
    }
    if (!body.name?.trim()) {
      return err(400, 'validation', 'Name is required.', [
        { field: 'name', message: 'Name is required.' },
      ]);
    }

    const db = getDB();
    const opp = buildOpportunity(body);
    applyCloseState(
      opp,
      db.stages.find((s) => s.id === opp.stageId)?.classification,
      user.id,
      opp.createdAt,
    );
    db.opportunities.push(opp);
    db.stageHistory.push({
      id: genId('h'),
      opportunityId: opp.id,
      fromStageId: null,
      toStageId: opp.stageId,
      userId: user.id,
      timestamp: nowISO(),
    });
    recordAudit({
      action: 'create',
      entity: 'opportunity',
      entityId: opp.id,
      after: opp,
    });
    persist();
    return json(opp, 201);
  }),

  http.patch('/api/opportunities/:id', async ({ request, params }) => {
    const user = requireUser();
    if (!user) return err(401, 'unauthorized', 'Authentication required.');
    if (!canEdit(user))
      return err(403, 'forbidden', 'You do not have permission to edit opportunities.');
    const db = getDB();
    const index = db.opportunities.findIndex((o) => o.id === params.id);
    if (index < 0) return err(404, 'not_found', 'Opportunity not found.');
    const body = (await request.json()) as Partial<Opportunity>;
    const existing = db.opportunities[index];
    const before = { ...existing };
    const updated = buildOpportunity({ ...existing, ...body }, existing);
    db.opportunities[index] = updated;
    recordAudit({
      action: updated.stageId !== existing.stageId ? 'stage_move' : 'update',
      entity: 'opportunity',
      entityId: updated.id,
      before,
      after: updated,
    });
    persist();
    return json(updated);
  }),

  http.delete('/api/opportunities/:id', ({ params }) => {
    const user = requireUser();
    if (!user) return err(401, 'unauthorized', 'Authentication required.');
    if (!canEdit(user))
      return err(403, 'forbidden', 'You do not have permission to delete opportunities.');
    const db = getDB();
    const index = db.opportunities.findIndex((o) => o.id === params.id);
    if (index < 0) return err(404, 'not_found', 'Opportunity not found.');
    const [deleted] = db.opportunities.splice(index, 1);
    recordAudit({
      action: 'delete',
      entity: 'opportunity',
      entityId: deleted.id,
      before: deleted,
    });
    persist();
    return json({ ok: true });
  }),

  http.post('/api/opportunities/:id/stage', async ({ request, params }) => {
    const user = requireUser();
    if (!user) return err(401, 'unauthorized', 'Authentication required.');
    if (!canEdit(user))
      return err(403, 'forbidden', 'You do not have permission to move opportunities.');
    const db = getDB();
    const opp = db.opportunities.find((o) => o.id === params.id);
    if (!opp) return err(404, 'not_found', 'Opportunity not found.');
    const body = (await request.json()) as {
      toStageId: string;
      probabilityChoice?: 'keep' | 'default';
      lossReason?: string;
    };
    const stage = db.stages.find((s) => s.id === body.toStageId);
    if (!stage) return err(400, 'validation', 'Unknown stage.');

    const before = { ...opp };
    const fromStageId = opp.stageId;
    opp.stageId = stage.id;
    if (body.probabilityChoice === 'keep') {
      opp.probabilityManual = true;
    } else {
      opp.probability = stage.winProbability;
      opp.probabilityManual = false;
    }
    if (stage.classification === 'lost') {
      opp.lossReason = body.lossReason ?? opp.lossReason ?? '';
    } else {
      opp.lossReason = undefined;
    }
    const now = nowISO();
    applyCloseState(opp, stage.classification, user.id, now);
    opp.updatedAt = now;
    opp.updatedBy = user.id;

    db.stageHistory.push({
      id: genId('h'),
      opportunityId: opp.id,
      fromStageId,
      toStageId: stage.id,
      userId: user.id,
      timestamp: nowISO(),
    });
    recordAudit({
      action: 'stage_move',
      entity: 'opportunity',
      entityId: opp.id,
      before,
      after: opp,
    });
    persist();
    return json(opp);
  }),
];
