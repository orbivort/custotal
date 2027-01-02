// Custody export acceptance suite (P0 item 2).
//
// The promise is not "a file downloads": it is that the file is a complete,
// verifiable, restorable copy of the workspace. So this suite checks the three
// layers that make that true — the preview counts, the archive's own manifest and
// checksums, and a full round trip through a fresh database with record-level
// equality for every table (including rows the UI considers trash).
import { createHash } from 'node:crypto';
import request from 'supertest';
import { beforeAll, describe, expect, it } from 'vitest';
import type { CustodyExportManifest } from '@custotal/contracts/domain';
import { CONTACTS, USERS } from '../../fixtures/demo-ids.ts';
import { seedDemoWorkspace } from '../../fixtures/demo-workspace.ts';
import { prisma } from '../../../src/db.ts';
import { EXCLUDED_TABLES, EXPORT_ENTITIES } from '../../../src/services/custody-export-registry.ts';
import { resetDatabase } from '../../support/db.ts';
import { ALL_TABLES } from '../../support/schema-tables.ts';
import { restoreCustodyArchive } from '../../support/custody-restore.ts';
import { unzip } from '../../support/unzip.ts';
import { app } from '../../support/app.ts';
import { authedAgent } from '../../support/auth.ts';

type Agent = Awaited<ReturnType<typeof authedAgent>>;

async function tableCount(table: string): Promise<number> {
  const rows = await prisma.$queryRawUnsafe<Array<{ count: number }>>(
    `SELECT COUNT(*)::int AS count FROM "${table}"`,
  );
  return rows[0].count;
}

/** Downloads the archive as raw bytes (supertest does not buffer ZIP by default). */
function downloadArchive(agent: Agent): Promise<{ body: Buffer; headers: Record<string, string> }> {
  return new Promise((resolve, reject) => {
    agent
      .get('/api/admin/export/archive')
      .buffer(true)
      .parse((response, callback) => {
        const chunks: Buffer[] = [];
        const stream = response as unknown as NodeJS.ReadableStream;
        stream.on('data', (chunk: Buffer) => chunks.push(chunk));
        stream.on('end', () => callback(null, Buffer.concat(chunks)));
        stream.on('error', (error: Error) => callback(error, null));
      })
      .end((error, response) => {
        if (error) reject(error);
        else resolve({ body: response.body as Buffer, headers: response.headers });
      });
  });
}

/** Stable string form of a row: sorted keys, ISO timestamps, JSONB order ignored. */
function canonical(value: unknown): unknown {
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map(canonical);
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([key, entry]) => [key, canonical(entry)]),
    );
  }
  return value;
}

/** Every table, serialised the same way before and after the round trip. */
async function snapshotAll(): Promise<Map<string, string>> {
  const snapshot = new Map<string, string>();
  for (const table of ALL_TABLES) {
    const rows = await prisma.$queryRawUnsafe<Record<string, unknown>[]>(
      `SELECT * FROM "${table}" ORDER BY "id"`,
    );
    snapshot.set(table, JSON.stringify(rows.map(canonical)));
  }
  return snapshot;
}

describe('custody export', () => {
  beforeAll(async () => {
    await seedDemoWorkspace();
    // Cover the two tables the demo fixture leaves empty, so the round trip is
    // not silently skipping JSON columns or the audit trail.
    await prisma.importMappingTemplate.create({
      data: {
        entity: 'contact',
        name: 'Custody export probe',
        mapping: { 'First name': 'firstName', 'Last name': 'lastName' },
        ownerColumn: 'Owner',
      },
    });
    await prisma.auditEvent.create({
      data: {
        actorId: USERS.sam,
        actorName: 'Sam Sample',
        actorEmail: 'sam@example.com',
        action: 'update',
        entity: 'contact',
        entityId: CONTACTS.laura,
        before: { lastName: 'Alpha' },
        after: { lastName: 'Probe' },
        requestId: 'custody-export-probe',
        ip: '127.0.0.1',
      },
    });
  });

  it('is administrator-only: 401 anonymous, 403 for every other role', async () => {
    await request(app).get('/api/admin/export/archive').expect(401);
    await request(app).get('/api/admin/export').expect(401);

    const rep = await authedAgent('alex@example.com');
    await rep.get('/api/admin/export/archive').expect(403);
    await rep.get('/api/admin/export').expect(403);

    const manager = await authedAgent('dana@example.com');
    await manager.get('/api/admin/export/archive').expect(403);
  });

  it('previews one count per entity, including soft-deleted rows', async () => {
    const admin = await authedAgent('sam@example.com');
    const res = await admin.get('/api/admin/export').expect(200);

    const entities = res.body.entities as Array<{
      table: string;
      rows: number;
      deletedRows: number;
      restoreOrder: number;
    }>;

    expect(entities.map((entity) => entity.table)).toEqual(
      EXPORT_ENTITIES.map((entity) => entity.table),
    );
    expect(entities.map((entity) => entity.restoreOrder)).toEqual(
      EXPORT_ENTITIES.map((entity) => entity.restoreOrder),
    );

    for (const entity of entities) {
      expect(entity.rows).toBe(await tableCount(entity.table));
    }

    // Trash is included: the demo fixture ships one deleted account, one deleted
    // contact and one deleted interaction relationship state.
    const account = entities.find((entity) => entity.table === 'Account');
    const contact = entities.find((entity) => entity.table === 'Contact');
    expect(account?.deletedRows).toBe(1);
    expect(contact?.deletedRows).toBe(1);

    expect((res.body.excluded as Array<{ table: string }>).map((entry) => entry.table)).toEqual([
      'Session',
      'PasswordResetToken',
      'AutomationClientSecret',
      'AutomationAccessToken',
      'AutomationWebhook',
      'AutomationEvent',
      'AutomationDelivery',
      'AutomationClient',
    ]);
    expect(res.body.totals.rows).toBe(
      entities.reduce((sum: number, entity) => sum + entity.rows, 0),
    );
  });

  it('ships a verifiable archive that restores record for record into a fresh database', async () => {
    const admin = await authedAgent('sam@example.com');
    const before = await snapshotAll();

    const download = await downloadArchive(admin);
    expect(download.headers['content-type']).toBe('application/zip');
    expect(download.headers['content-disposition']).toMatch(
      /^attachment; filename="custotal-custody-.+-v1\.zip"$/,
    );
    expect(download.headers['cache-control']).toBe('no-store');

    const files = unzip(download.body);
    const manifest = JSON.parse(
      files.get('manifest.json')?.toString('utf8') ?? 'null',
    ) as CustodyExportManifest;

    expect(manifest).not.toBeNull();
    expect(manifest.formatVersion).toBe(1);
    expect(manifest.exportedBy).toMatchObject({ id: USERS.sam, email: 'sam@example.com' });
    expect(manifest.entities.map((entity) => entity.table)).toEqual(
      EXPORT_ENTITIES.map((entity) => entity.table),
    );

    // The registry is the only source of truth: every table is either exported
    // or named in the exclusion list — never silently forgotten.
    const covered = new Set([
      ...EXPORT_ENTITIES.map((entity) => entity.table),
      ...EXCLUDED_TABLES.map((entry) => entry.table),
    ]);
    expect(covered).toEqual(new Set(ALL_TABLES));

    for (const summary of manifest.entities) {
      const entity = EXPORT_ENTITIES.find((candidate) => candidate.key === summary.key);
      expect(entity).toBeDefined();
      if (!entity) continue;

      const json = JSON.parse(
        files.get(`entities/${entity.key}.json`)?.toString('utf8') ?? 'null',
      ) as Record<string, unknown>[];
      expect(json).toHaveLength(summary.rows);
      expect(summary.rows).toBe(await tableCount(entity.table));

      for (const row of json) {
        // Drift guard: the CSV header, schema.json and the row keys all come
        // from the same column list.
        expect(Object.keys(row)).toEqual(entity.columns.map((column) => column.name));
      }

      const csv = files.get(`entities/${entity.key}.csv`)?.toString('utf8') ?? '';
      const header = csv.split('\r\n')[0];
      expect(header).toBe(entity.columns.map((column) => column.name).join(','));
    }

    // Every hash in the manifest matches the bytes the reader extracted, and
    // SHA256SUMS is a working `sha256sum -c` file that also covers the manifest.
    for (const file of manifest.files) {
      const content = files.get(file.path);
      expect(content, file.path).toBeDefined();
      expect(content?.length).toBe(file.bytes);
      expect(createHash('sha256').update(content!).digest('hex')).toBe(file.sha256);
    }

    const checksums = (files.get('SHA256SUMS')?.toString('utf8') ?? '').trim().split('\n');
    expect(checksums).toHaveLength(manifest.files.length + 1);
    for (const line of checksums) {
      const [hash, path] = line.split('  ');
      expect(files.get(path), path).toBeDefined();
      expect(createHash('sha256').update(files.get(path)!).digest('hex')).toBe(hash);
    }
    expect(checksums.some((line) => line.endsWith('  manifest.json'))).toBe(true);

    // ---- The round trip ---------------------------------------------------
    await resetDatabase();
    const restored = await restoreCustodyArchive(prisma, download.body);
    for (const entity of manifest.entities) {
      expect(restored.counts.get(entity.table), entity.table).toBe(entity.rows);
    }

    const after = await snapshotAll();
    // Sessions and reset tokens are excluded by design, so they cannot be equal
    // after the restore — the point is that every exported table is.
    for (const entry of EXCLUDED_TABLES) {
      before.delete(entry.table);
      after.delete(entry.table);
      expect(await tableCount(entry.table), entry.table).toBe(0);
    }
    expect(after).toEqual(before);
  });
});
