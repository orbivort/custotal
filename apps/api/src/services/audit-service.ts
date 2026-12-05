// Read side of the audit trail. Nothing here writes: reads and exports are not
// themselves audited (that would be recursive, unbounded, and would let a
// read-only administrator inflate the trail).
import { prisma } from '../db.ts';
import type { AuditEvent as AuditEventRow, Prisma } from '../generated/prisma/client.ts';
import { errors } from '../lib/errors.ts';
import { optionalString } from '../lib/validation.ts';
import { toAuditEvent } from '../serializers.ts';
import { isAuditAction, isAuditEntity } from '@custotal/contracts/validation';
import type { AuditEvent, AuditFilter, AuditTrailPayload } from '@custotal/contracts/domain';

/** Rows fetched per export batch. Caps memory and the size of each read. */
export const AUDIT_EXPORT_BATCH_SIZE = 500;

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;
const MS_PER_DAY = 86_400_000;

export interface AuditListParams extends AuditFilter {
  page?: number;
  pageSize?: number;
}

/** ISO date or date-time; a bare date is anchored to midnight UTC. */
function parseBound(value: string | undefined, field: 'from' | 'to'): Date | undefined {
  const raw = optionalString(value);
  if (!raw) return undefined;
  const parsed = new Date(DATE_ONLY.test(raw) ? `${raw}T00:00:00.000Z` : raw);
  if (Number.isNaN(parsed.getTime())) {
    throw errors.validation([
      {
        field,
        message: `${field === 'from' ? 'From' : 'To'} must be an ISO date (YYYY-MM-DD) or date-time.`,
      },
    ]);
  }
  return parsed;
}

/**
 * Builds the Prisma filter. An unknown `entity`/`action` or an unparsable date is
 * a 400 naming the offending query parameter — a filter is never silently
 * ignored, because that would hand an administrator a wider result set than the
 * one they asked for.
 */
function buildWhere(params: AuditFilter): Prisma.AuditEventWhereInput {
  const actorId = optionalString(params.actorId);

  const entity = optionalString(params.entity);
  if (entity && !isAuditEntity(entity)) {
    throw errors.validation([{ field: 'entity', message: 'Unknown audit entity.' }]);
  }

  const action = optionalString(params.action);
  if (action && !isAuditAction(action)) {
    throw errors.validation([{ field: 'action', message: 'Unknown audit action.' }]);
  }

  const from = parseBound(params.from, 'from');
  const rawTo = optionalString(params.to);
  const to = parseBound(rawTo, 'to');
  // A bare date means "through the end of that day": exclusive bound on the next
  // midnight. A full date-time is taken literally and applied inclusively.
  const toExclusive =
    rawTo && DATE_ONLY.test(rawTo) && to ? new Date(to.getTime() + MS_PER_DAY) : null;

  const timestamp =
    from || to
      ? {
          ...(from ? { gte: from } : {}),
          ...(to ? (toExclusive ? { lt: toExclusive } : { lte: to }) : {}),
        }
      : undefined;

  return {
    ...(actorId ? { actorId } : {}),
    ...(entity ? { entity } : {}),
    ...(action ? { action } : {}),
    ...(timestamp ? { timestamp } : {}),
  };
}

function cleanPagination(page?: number, pageSize?: number): { page: number; pageSize: number } {
  const p = Number.isFinite(page) ? Math.max(1, Math.trunc(page ?? 1)) : 1;
  const ps = Number.isFinite(pageSize)
    ? Math.min(100, Math.max(1, Math.trunc(pageSize ?? 25)))
    : 25;
  return { page: p, pageSize: ps };
}

/** Filtered, paginated trail (GET /api/admin/audit). */
export async function listAuditEvents(params: AuditListParams): Promise<AuditTrailPayload> {
  const where = buildWhere(params);
  const { page, pageSize } = cleanPagination(params.page, params.pageSize);

  const [total, rows] = await Promise.all([
    prisma.auditEvent.count({ where }),
    prisma.auditEvent.findMany({
      where,
      // `id` breaks ties inside one millisecond (uuidv7 is time-ordered), so a
      // page boundary can never duplicate or drop a row.
      orderBy: [{ timestamp: 'desc' }, { id: 'desc' }],
      skip: (page - 1) * pageSize,
      take: pageSize,
    }),
  ]);

  return { items: rows.map(toAuditEvent), total, page, pageSize };
}

/**
 * Streams the filtered trail in keyset batches for export. No `count` is issued
 * and no page is materialised, so a mature trail never becomes one large
 * in-memory array.
 */
export async function* iterateAuditEvents(filter: AuditFilter): AsyncGenerator<AuditEvent[]> {
  const where = buildWhere(filter);
  let cursor: string | null = null;

  for (;;) {
    // The explicit row type breaks the inference cycle `rows -> cursor -> rows`
    // that an inline conditional cursor would otherwise create.
    const rows: AuditEventRow[] = await prisma.auditEvent.findMany({
      where,
      orderBy: [{ timestamp: 'desc' }, { id: 'desc' }],
      take: AUDIT_EXPORT_BATCH_SIZE,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    });
    if (rows.length === 0) return;
    cursor = rows[rows.length - 1].id;
    yield rows.map(toAuditEvent);
    if (rows.length < AUDIT_EXPORT_BATCH_SIZE) return;
  }
}
