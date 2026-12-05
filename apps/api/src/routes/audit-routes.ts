// Admin-only audit trail: the paginated list the SPA renders, and a streaming
// CSV/JSON export of the current filter selection. Mounted under the existing
// admin router, so `requireAdmin` (and its 401/403 semantics) is inherited.
import { Router } from 'express';
import type { Response } from 'express';
import { logger } from '../logger.ts';
import { errors } from '../lib/errors.ts';
import { toCsv } from '../lib/csv.ts';
import { qnum, qstr } from '../lib/query.ts';
import * as auditService from '../services/audit-service.ts';
import type { AuditExportFormat, AuditFilter } from '@custotal/contracts/domain';

export const auditRouter = Router();

/** CSV column order. Snapshot columns are JSON-encoded by `csvCell`. */
const CSV_HEADERS = [
  'timestamp',
  'actorName',
  'actorEmail',
  'actorId',
  'action',
  'entity',
  'entityId',
  'requestId',
  'ip',
  'before',
  'after',
] as const;

function filtersFrom(query: Record<string, unknown>): AuditFilter {
  return {
    actorId: qstr(query.actorId),
    entity: qstr(query.entity) as AuditFilter['entity'],
    action: qstr(query.action) as AuditFilter['action'],
    from: qstr(query.from),
    to: qstr(query.to),
  };
}

auditRouter.get('/', async (req, res) => {
  const payload = await auditService.listAuditEvents({
    ...filtersFrom(req.query as Record<string, unknown>),
    page: qnum(req.query.page),
    pageSize: qnum(req.query.pageSize),
  });
  res.json(payload);
});

/** Writes a chunk, waiting for the socket to drain when the buffer is full. */
async function write(res: Response, chunk: string): Promise<void> {
  if (!res.write(chunk)) {
    await new Promise<void>((resolve) => res.once('drain', resolve));
  }
}

auditRouter.get('/export', async (req, res) => {
  const rawFormat = qstr(req.query.format) ?? 'json';
  if (rawFormat !== 'csv' && rawFormat !== 'json') {
    throw errors.validation([{ field: 'format', message: 'Format must be "csv" or "json".' }]);
  }
  const format = rawFormat as AuditExportFormat;
  const filter = filtersFrom(req.query as Record<string, unknown>);
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  res.setHeader('Content-Disposition', `attachment; filename="custotal-audit-${stamp}.${format}"`);
  res.setHeader(
    'Content-Type',
    format === 'csv' ? 'text/csv; charset=utf-8' : 'application/json; charset=utf-8',
  );

  try {
    if (format === 'csv') {
      await write(res, toCsv(CSV_HEADERS, []));
      for await (const batch of auditService.iterateAuditEvents(filter)) {
        await write(
          res,
          toCsv(
            [],
            batch.map((event) => [
              event.timestamp,
              event.actorName,
              event.actorEmail,
              event.actorId,
              event.action,
              event.entity,
              event.entityId,
              event.requestId,
              event.ip,
              event.before,
              event.after,
            ]),
          ),
        );
      }
    } else {
      await write(res, `{"exportedAt":${JSON.stringify(new Date().toISOString())},"events":[`);
      let first = true;
      for await (const batch of auditService.iterateAuditEvents(filter)) {
        for (const event of batch) {
          await write(res, `${first ? '' : ','}${JSON.stringify(event)}`);
          first = false;
        }
      }
      await write(res, ']}');
    }
  } catch (error) {
    // Headers are already sent, so the error envelope can no longer be returned:
    // log it and end the stream rather than letting the global handler try (and
    // fail) to write a status line.
    logger.error({ err: error }, 'audit export failed');
  } finally {
    res.end();
  }
});
