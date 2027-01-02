// The single writer of the append-only audit trail.
//
// `recordAudit` requires a transaction client on purpose: atomicity is enforced
// by the type system rather than by convention. Every mutating service composes
// its domain write and this insert inside one `$transaction`, so a change can
// never exist without its record, and an audit failure rolls the change back.
//
// Snapshots are the serialized DTO (`toAccount`, `toUser`, …) — never a raw
// Prisma row. Those mappers already omit `passwordHash` and token digests, so
// keeping credentials out of the trail is a structural property, not a scrub
// list that a future field could silently miss.
import type { Prisma } from '../generated/prisma/client.ts';
import type { AuditAction, AuditEntity } from '@custotal/contracts/domain';
import { currentRequestContext, type AuditActor } from './request-context.ts';

export interface AuditEntry {
  action: AuditAction;
  entity: AuditEntity;
  entityId?: string | null;
  /** Serialized record before the change; omitted on create. */
  before?: object | null;
  /** Serialized record after the change; omitted on hard delete/purge. */
  after?: object | null;
  /**
   * Explicit actor for events with no session (successful sign-in creates the
   * session afterwards; a failed sign-in has no user at all). Omit to use the
   * request actor from the context.
   */
  actor?: AuditActor | null;
}

/** Inserts one immutable audit row inside the caller's transaction. */
export async function recordAudit(tx: Prisma.TransactionClient, entry: AuditEntry): Promise<void> {
  const context = currentRequestContext();
  const actor = entry.actor === undefined ? (context?.actor ?? null) : entry.actor;

  const data: Prisma.AuditEventUncheckedCreateInput = {
    action: entry.action,
    entity: entry.entity,
    entityId: entry.entityId ?? null,
    requestId: context?.requestId ?? null,
    ip: context?.ip ?? null,
    actorType: actor?.type ?? 'user',
    ...(context?.idempotency
      ? {
          idempotencyKey: context.idempotency.key,
          idempotencyRequestHash: context.idempotency.requestHash,
        }
      : {}),
  };
  if (actor?.id) data.actorId = actor.id;
  if (actor?.name) data.actorName = actor.name;
  if (actor?.email) data.actorEmail = actor.email;
  if (actor?.credentialId) data.credentialId = actor.credentialId;
  if (entry.before) data.before = entry.before as unknown as Prisma.InputJsonValue;
  if (entry.after) data.after = entry.after as unknown as Prisma.InputJsonValue;

  await tx.auditEvent.create({ data });
}
