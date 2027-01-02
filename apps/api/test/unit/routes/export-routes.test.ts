// Unit tests for the custody export routes.
//
// Pure unit tests: the export service is mocked at the module boundary and the
// Prisma singleton is stubbed, so the real `authedUser` gate loads without a
// database and no HTTP server is started. The route owns three things worth
// pinning down — the download headers, the back-pressure/cancellation contract
// of the streamed response, and the mapping of stream failures onto either a
// 400 envelope or a deliberately truncated ZIP.
import type { NextFunction, Request, Response } from 'express';
import type { Mock } from 'vitest';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../../src/db.ts', () => ({
  prisma: { session: { findFirst: vi.fn(), update: vi.fn() } },
}));

vi.mock('../../../src/logger.ts', () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), child: vi.fn() },
}));

// The service module is replaced wholesale so the route's `instanceof` check
// still runs against the class it imports — the mock exports its own
// `ExportAbortedError`, which is the one both sides share.
vi.mock('../../../src/services/custody-export-service.ts', () => {
  class ExportAbortedError extends Error {
    constructor() {
      super('The client disconnected before the archive finished.');
      this.name = 'ExportAbortedError';
    }
  }
  return {
    ExportAbortedError,
    getCustodyExportSummary: vi.fn(),
    streamCustodyArchive: vi.fn(),
  };
});

import * as exportService from '../../../src/services/custody-export-service.ts';
import type { CustodyArchiveOptions } from '../../../src/services/custody-export-service.ts';
import { logger } from '../../../src/logger.ts';
import { ApiError } from '../../../src/lib/errors.ts';
import { ZipArchiveOverflowError } from '../../../src/lib/zip.ts';
import { exportRouter } from '../../../src/routes/export-routes.ts';
import { mockReq } from '../../support/mocks/express.ts';
import { call, findRoute, routerGuards } from '../../support/mocks/router.ts';
import type {
  CustodyExportEntitySummary,
  CustodyExportManifest,
  CustodyExportSummary,
  User,
} from '@custotal/contracts/domain';

const service = exportService as unknown as Record<keyof typeof exportService, Mock>;

const admin: User = {
  id: 'admin-1',
  name: 'Root',
  email: 'root@example.com',
  role: 'admin',
  authMethod: 'local',
};

const entity: CustodyExportEntitySummary = {
  key: 'contact',
  table: 'Contact',
  label: 'Contacts',
  rows: 2,
  deletedRows: 1,
  restoreOrder: 1,
};

const summary: CustodyExportSummary = {
  formatVersion: 1,
  custotalVersion: '1.2.3',
  generatedAt: '2026-12-05T00:00:00.000Z',
  entities: [entity],
  excluded: [{ table: 'Session', reason: 'Live sign-in sessions.' }],
  totals: { entities: 1, rows: 2, deletedRows: 1 },
};

const manifest: CustodyExportManifest = {
  ...summary,
  exportedBy: { id: admin.id, name: admin.name, email: admin.email },
  files: [
    { path: 'schema.json', kind: 'schema', bytes: 10, sha256: 'a'.repeat(64) },
    { path: 'entities/contact.json', kind: 'json', bytes: 20, sha256: 'b'.repeat(64), rows: 2 },
  ],
};

type ResListener = () => void;

/**
 * Streaming response double. It records what Node's ServerResponse exposes to
 * the route — headers, flushed chunks, `headersSent` / `writableEnded` /
 * `destroyed` — and lets a test drive the socket events by hand, which is the
 * only way to exercise back-pressure and client disconnects without a server.
 */
function mockStreamRes() {
  const listeners = new Map<string, ResListener[]>();
  const res = {
    headers: {} as Record<string, string>,
    chunks: [] as number[][],
    bytes: 0,
    destroyed: false,
    headersSent: false,
    writableEnded: false,
    endCalls: 0,
    /** `false` simulates a full kernel buffer — `write()` applies back-pressure. */
    writable: true,
    setHeader(name: string, value: string) {
      res.headers[name.toLowerCase()] = value;
      return res;
    },
    write(chunk: Uint8Array) {
      res.chunks.push(Array.from(chunk));
      res.bytes += chunk.length;
      res.headersSent = true;
      return res.writable;
    },
    end() {
      res.endCalls += 1;
      res.headersSent = true;
      res.writableEnded = true;
      return res;
    },
    once(event: string, listener: ResListener) {
      listeners.set(event, [...(listeners.get(event) ?? []), listener]);
      return res;
    },
    off(event: string, listener: ResListener) {
      listeners.set(
        event,
        (listeners.get(event) ?? []).filter((entry) => entry !== listener),
      );
      return res;
    },
    /** Fire a socket event, like the kernel would. */
    emit(event: string) {
      const pending = listeners.get(event) ?? [];
      listeners.set(event, []);
      for (const listener of pending) listener();
    },
    listenerCount(event: string) {
      return (listeners.get(event) ?? []).length;
    },
  };
  return res;
}

/** Drives the archive handler with the streaming double. */
function invokeArchive(
  options: { user?: User | null; writable?: boolean; destroyed?: boolean } = {},
) {
  const { handler } = findRoute(exportRouter, 'get', '/archive');
  const res = mockStreamRes();
  res.writable = options.writable ?? true;
  // Set before the handler runs: the first `write()` happens synchronously
  // inside the service call, so a later assignment would arrive too late.
  res.destroyed = options.destroyed ?? false;
  const req = mockReq({
    params: {},
    query: {},
    user: options.user === null ? undefined : (options.user ?? admin),
  } as unknown as Partial<Request>);
  const next = vi.fn() as unknown as NextFunction;
  const done = (async () => {
    await handler(req, res as unknown as Response, next);
  })();
  return { req, res, next, done };
}

beforeEach(() => {
  vi.clearAllMocks();
  service.getCustodyExportSummary.mockResolvedValue(summary);
  service.streamCustodyArchive.mockResolvedValue(manifest);
});

describe('route shape', () => {
  it('registers the preview and the archive as GET routes', () => {
    expect(findRoute(exportRouter, 'get', '/').methods).toContain('get');
    expect(findRoute(exportRouter, 'get', '/archive').methods).toContain('get');
  });

  it('carries no router-level guard — the admin mount supplies requireAdmin', () => {
    expect(routerGuards(exportRouter)).toHaveLength(0);
  });
});

describe('GET /api/admin/export', () => {
  it('returns the summary unchanged', async () => {
    const { res, done } = call(exportRouter, 'get', '/', { user: admin });
    await done;

    expect(service.getCustodyExportSummary).toHaveBeenCalledTimes(1);
    expect(res.body).toBe(summary);
  });

  it('propagates summary failures to the error handler', async () => {
    const failure = new Error('database unavailable');
    service.getCustodyExportSummary.mockRejectedValue(failure);
    const { res, done } = call(exportRouter, 'get', '/', { user: admin });

    await expect(done).rejects.toBe(failure);
    expect(res.body).toBeUndefined();
  });
});

describe('GET /api/admin/export/archive — response contract', () => {
  it('rejects an unauthenticated request before any header is written', async () => {
    const { res, done } = invokeArchive({ user: null });

    const failure = (await done.catch((error: unknown) => error)) as ApiError;
    expect(failure).toBeInstanceOf(ApiError);
    expect(failure.status).toBe(401);
    expect(res.headers).toEqual({});
    expect(res.endCalls).toBe(0);
    expect(service.streamCustodyArchive).not.toHaveBeenCalled();
  });

  it('labels the download as an uncacheable ZIP attachment', async () => {
    const { res, done } = invokeArchive();
    await done;

    expect(res.headers['content-type']).toBe('application/zip');
    expect(res.headers['cache-control']).toBe('no-store');
    // The colon and dot separators of the ISO stamp are replaced so the value
    // stays a valid filename on every platform.
    expect(res.headers['content-disposition']).toMatch(
      /^attachment; filename="custotal-custody-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z-v1\.zip"$/,
    );
  });

  it('writes every chunk, counts the bytes and closes the response', async () => {
    service.streamCustodyArchive.mockImplementation(async ({ write }) => {
      await write(Uint8Array.from([1, 2]));
      await write(Uint8Array.from([3]));
      return manifest;
    });

    const { res, done } = invokeArchive();
    await done;

    expect(res.chunks).toEqual([[1, 2], [3]]);
    expect(res.bytes).toBe(3);
    expect(res.endCalls).toBe(1);
    expect(res.writableEnded).toBe(true);
  });

  it('hands the caller, the writer and the abort probe to the service', async () => {
    let captured: CustodyArchiveOptions | undefined;
    service.streamCustodyArchive.mockImplementation((options: CustodyArchiveOptions) => {
      captured = options;
      return Promise.resolve(manifest);
    });

    const { res, done } = invokeArchive();
    await done;

    expect(captured?.exportedBy).toBe(admin);
    expect(typeof captured?.write).toBe('function');
    expect(typeof captured?.isAborted).toBe('function');
    res.destroyed = true;
    expect(captured?.isAborted?.()).toBe(true);
  });

  it('logs the completed export with the manifest totals', async () => {
    service.streamCustodyArchive.mockImplementation(async ({ write }) => {
      await write(Uint8Array.from([1, 2, 3, 4]));
      return manifest;
    });

    const { done } = invokeArchive();
    await done;

    expect(logger.info).toHaveBeenCalledWith(
      {
        event: 'custody_export',
        actorId: admin.id,
        entities: manifest.totals.entities,
        rows: manifest.totals.rows,
        deletedRows: manifest.totals.deletedRows,
        bytes: 4,
        durationMs: expect.any(Number),
      },
      'custody export completed',
    );
  });

  it('does not end a response that the stream already closed', async () => {
    service.streamCustodyArchive.mockImplementation(() => Promise.resolve(manifest));

    const { res, done } = invokeArchive();
    // The socket finished on its own before the handler reached `finally`.
    res.headersSent = true;
    res.writableEnded = true;
    await done;

    expect(res.endCalls).toBe(0);
  });
});

describe('GET /api/admin/export/archive — back-pressure', () => {
  it('waits for drain before writing the next chunk', async () => {
    service.streamCustodyArchive.mockImplementation(async ({ write }) => {
      await write(Uint8Array.from([7]));
      return manifest;
    });

    const { res, done } = invokeArchive({ writable: false });
    expect(res.listenerCount('drain')).toBe(1);
    expect(res.listenerCount('close')).toBe(1);

    res.emit('drain');
    await done;

    expect(res.chunks).toEqual([[7]]);
    // Both listeners are removed once the wait is over.
    expect(res.listenerCount('drain')).toBe(0);
    expect(res.listenerCount('close')).toBe(0);
    expect(res.endCalls).toBe(1);
  });

  it('aborts when the connection closes while waiting for drain', async () => {
    service.streamCustodyArchive.mockImplementation(async ({ write }) => {
      await write(Uint8Array.from([7]));
      return manifest;
    });

    const { res, done } = invokeArchive({ writable: false });
    res.emit('close');
    await done;

    expect(logger.info).toHaveBeenCalledWith(
      { event: 'custody_export_aborted', actorId: admin.id, bytes: 1 },
      'custody export aborted by the client',
    );
    expect(logger.error).not.toHaveBeenCalled();
    expect(res.endCalls).toBe(1);
  });
});

describe('GET /api/admin/export/archive — failures', () => {
  it('aborts before writing when the response is already destroyed', async () => {
    service.streamCustodyArchive.mockImplementation(async ({ write }) => {
      await write(Uint8Array.from([1]));
      return manifest;
    });

    const { res, done } = invokeArchive({ destroyed: true });
    await done;

    expect(res.chunks).toEqual([]);
    expect(res.bytes).toBe(0);
    // The counter is incremented before the chunk is handed to the socket, so
    // the aborted chunk is still reported in the log.
    expect(logger.info).toHaveBeenCalledWith(
      { event: 'custody_export_aborted', actorId: admin.id, bytes: 1 },
      'custody export aborted by the client',
    );
    // Nothing was written, so there is nothing to close either.
    expect(res.endCalls).toBe(0);
  });

  it('returns a 400 envelope when the archive overflows before the first byte', async () => {
    service.streamCustodyArchive.mockRejectedValue(new ZipArchiveOverflowError('too large'));
    const { res, done } = invokeArchive();

    const failure = (await done.catch((error: unknown) => error)) as ApiError;
    expect(failure).toBeInstanceOf(ApiError);
    expect(failure.status).toBe(400);
    expect(failure.code).toBe('export_too_large');
    expect(failure.message).toContain('4 GiB');
    expect(logger.warn).toHaveBeenCalledWith(
      { event: 'custody_export_too_large', actorId: admin.id },
      'export too large',
    );
    expect(res.headersSent).toBe(false);
    expect(res.endCalls).toBe(0);
  });

  it('cuts the stream when the overflow happens after the first byte', async () => {
    service.streamCustodyArchive.mockImplementation(async ({ write }) => {
      await write(Uint8Array.from([1]));
      throw new ZipArchiveOverflowError('too large');
    });

    const { res, done } = invokeArchive();
    await done;

    expect(logger.error).toHaveBeenCalledWith(
      { event: 'custody_export_too_large', actorId: admin.id, bytes: 1 },
      'custody export exceeded the archive size limit',
    );
    expect(res.endCalls).toBe(1);
    expect(res.writableEnded).toBe(true);
  });

  it('logs an unexpected failure and leaves an unstarted response untouched', async () => {
    const failure = new Error('database unavailable');
    service.streamCustodyArchive.mockRejectedValue(failure);
    const { res, done } = invokeArchive();
    await done;

    expect(logger.error).toHaveBeenCalledWith(
      { err: failure, event: 'custody_export_failed', actorId: admin.id, bytes: 0 },
      'custody export failed',
    );
    expect(res.headersSent).toBe(false);
    expect(res.endCalls).toBe(0);
  });

  it('ends a started response after an unexpected mid-stream failure', async () => {
    const failure = new Error('socket hang up');
    service.streamCustodyArchive.mockImplementation(async ({ write }) => {
      await write(Uint8Array.from([5, 6]));
      throw failure;
    });

    const { res, done } = invokeArchive();
    await done;

    expect(logger.error).toHaveBeenCalledWith(
      { err: failure, event: 'custody_export_failed', actorId: admin.id, bytes: 2 },
      'custody export failed',
    );
    expect(res.endCalls).toBe(1);
  });
});
