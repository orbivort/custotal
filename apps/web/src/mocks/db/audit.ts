import type { AuditAction, AuditEntity, AuditEvent } from '@custotal/contracts/domain';
import { genId, nowISO } from '../handlers/helpers';
import { getDB, persist } from './store';

export interface MockAuditEntry {
  action: AuditAction;
  entity: AuditEntity;
  entityId?: string;
  before?: object | null;
  after?: object | null;
  /** Explicit actor for events with no session (failed sign-in, resets). */
  actor?: { name?: string; email?: string } | null;
}

/**
 * Mock counterpart of the API's `recordAudit` helper. The demo has no
 * transactions, so this simply prepends an immutable row to the store; the
 * append-only guarantee is the absence of any update/delete path in the mocks.
 */
export function recordAudit(entry: MockAuditEntry): void {
  const db = getDB();
  const sessionUser = db.sessionUserId
    ? (db.users.find((u) => u.id === db.sessionUserId) ?? null)
    : null;
  const actor = entry.actor === undefined ? sessionUser : entry.actor;

  const event: AuditEvent = {
    id: genId('audit'),
    timestamp: nowISO(),
    // An explicit actor means "not the session user" (failed sign-in, resets), so
    // no id is attached and the row stays honest about who could be identified.
    actorId: entry.actor === undefined ? sessionUser?.id : undefined,
    actorName: actor?.name,
    actorEmail: actor?.email,
    action: entry.action,
    entity: entry.entity,
    entityId: entry.entityId,
    // The demo passes DTOs (interfaces without index signatures); the wire shape
    // only needs them to be JSON objects, so the cast is at this single boundary.
    before: (entry.before ?? undefined) as Record<string, unknown> | undefined,
    after: (entry.after ?? undefined) as Record<string, unknown> | undefined,
    requestId: `mock-${genId('req')}`,
    ip: '127.0.0.1',
  };
  db.auditEvents.unshift(event);
  persist();
}
