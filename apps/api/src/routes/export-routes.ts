// Custody export endpoints, mounted under the existing admin router so
// `requireAdmin` and its 401-vs-403 semantics apply unchanged.
//
// GET /          — preview: per-entity counts and what the archive will contain.
// GET /archive   — the archive itself, streamed as a ZIP.
//
// The archive is streamed rather than built on disk: a self-hosted instance may
// not want another writable volume, and holding a full export in memory or in a
// temp file would defeat the "one process, nothing to leak" property.
import { Router } from 'express';
import type { Response } from 'express';
import { logger } from '../logger.ts';
import { errors } from '../lib/errors.ts';
import { ZipArchiveOverflowError } from '../lib/zip.ts';
import { authedUser } from '../middleware/auth.ts';
import {
  ExportAbortedError,
  getCustodyExportSummary,
  streamCustodyArchive,
} from '../services/custody-export-service.ts';

export const exportRouter = Router();

exportRouter.get('/', async (_req, res) => {
  res.json(await getCustodyExportSummary());
});

/** Writes a chunk, rejecting when the client has gone away. */
async function writeChunk(res: Response, chunk: Uint8Array): Promise<void> {
  if (res.destroyed) throw new ExportAbortedError();
  if (res.write(chunk)) return;
  // The kernel buffer is full: wait for the socket to drain, but stop waiting
  // the moment the connection closes — otherwise a cancelled download would
  // keep the export reading tables forever.
  await new Promise<void>((resolve, reject) => {
    const cleanup = (): void => {
      res.off('drain', onDrain);
      res.off('close', onClose);
    };
    const onDrain = (): void => {
      cleanup();
      resolve();
    };
    const onClose = (): void => {
      cleanup();
      reject(new ExportAbortedError());
    };
    res.once('drain', onDrain);
    res.once('close', onClose);
  });
}

exportRouter.get('/archive', async (req, res) => {
  const user = authedUser(req);
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const filename = `custotal-custody-${stamp}-v1.zip`;

  res.setHeader('Content-Type', 'application/zip');
  res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
  // An export is a copy of the database: it must never sit in a shared cache.
  res.setHeader('Cache-Control', 'no-store');

  const startedAt = Date.now();
  let bytesWritten = 0;

  try {
    const manifest = await streamCustodyArchive({
      exportedBy: user,
      write: async (chunk) => {
        bytesWritten += chunk.length;
        await writeChunk(res, chunk);
      },
      isAborted: () => res.destroyed,
    });

    logger.info(
      {
        event: 'custody_export',
        actorId: user.id,
        entities: manifest.totals.entities,
        rows: manifest.totals.rows,
        deletedRows: manifest.totals.deletedRows,
        bytes: bytesWritten,
        durationMs: Date.now() - startedAt,
      },
      'custody export completed',
    );
  } catch (error) {
    if (error instanceof ExportAbortedError) {
      logger.info(
        { event: 'custody_export_aborted', actorId: user.id, bytes: bytesWritten },
        'custody export aborted by the client',
      );
    } else if (error instanceof ZipArchiveOverflowError) {
      // Before the first byte the standard envelope can still be returned;
      // after that the only honest option is to cut the stream, which leaves a
      // ZIP without a central directory — visibly incomplete, never a silently
      // truncated but "valid" archive.
      if (!res.headersSent) {
        logger.warn({ event: 'custody_export_too_large', actorId: user.id }, 'export too large');
        throw errors.badRequest(
          'export_too_large',
          'This workspace is too large for a single archive (4 GiB limit). Use pg_dump for a full backup.',
        );
      }
      logger.error(
        { event: 'custody_export_too_large', actorId: user.id, bytes: bytesWritten },
        'custody export exceeded the archive size limit',
      );
    } else {
      logger.error(
        { err: error, event: 'custody_export_failed', actorId: user.id, bytes: bytesWritten },
        'custody export failed',
      );
    }
  } finally {
    // Only close a response that has already started; an unstarted response must
    // stay untouched so the error handler can send the JSON envelope.
    if (res.headersSent && !res.writableEnded) res.end();
  }
});
