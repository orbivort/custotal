// Custody export: one self-describing archive of everything the workspace holds.
//
// The archive is assembled in a single streaming pass per entity and written
// straight into a ZIP container; no table is read into one array and nothing is
// buffered to hash it. Order inside the archive:
//
//   schema.json            structure, column types, restore order (written first
//                          so a reader sees the format before any data)
//   entities/<key>.json    authoritative, restorable copy (ISO-8601 timestamps)
//   entities/<key>.csv     spreadsheet copy, formula-injection guarded
//   manifest.json          counts and SHA-256 of every data entry (written last,
//                          because a hash is only known once its entry is done)
//   SHA256SUMS             one `sha256sum -c`-compatible line per file, including
//                          the manifest
//
// Sessions and password-reset tokens never enter the archive: they are live
// credentials, not customer data, and a restore should force re-authentication.
import { env } from '../config.ts';
import { prisma } from '../db.ts';
import { Prisma } from '../generated/prisma/client.ts';
import { toCsv } from '../lib/csv.ts';
import { dateOnlyString } from '../lib/time.ts';
import { ZipWriter } from '../lib/zip.ts';
import {
  EXCLUDED_TABLES,
  EXPORT_BATCH_SIZE,
  EXPORT_ENTITIES,
  entityFilePath,
} from './custody-export-registry.ts';
import type { ExportColumnType, ExportEntity } from './custody-export-registry.ts';
import type {
  CustodyExportEntitySummary,
  CustodyExportFile,
  CustodyExportManifest,
  CustodyExportSummary,
  User,
} from '@custotal/contracts/domain';

/** The client went away mid-stream; the route stops reading and logs it. */
export class ExportAbortedError extends Error {
  constructor() {
    super('The client disconnected before the archive finished.');
    this.name = 'ExportAbortedError';
  }
}

interface CountRow {
  entity_key: string;
  row_count: number;
  deleted_rows: number;
}

/** Per-entry counters, reported in the manifest. */
interface Progress {
  rows: number;
  deletedRows: number;
}

export interface CustodySchemaColumn {
  name: string;
  type: ExportColumnType;
  nullable: boolean;
}

/** `schema.json`: enough to rebuild the tables without the application. */
export interface CustodySchemaDocument {
  formatVersion: 1;
  custotalVersion: string;
  generatedAt: string;
  encoding: string;
  notes: string[];
  restoreOrder: string[];
  tables: {
    key: string;
    table: string;
    label: string;
    restoreOrder: number;
    primaryKey: 'id';
    columns: CustodySchemaColumn[];
  }[];
  excluded: { table: string; reason: string }[];
}

export interface CustodyArchiveOptions {
  exportedBy: User;
  /** Destination for every archive chunk, in order. */
  write: (chunk: Uint8Array) => Promise<void>;
  /** Checked between batches; true means the client is gone. */
  isAborted?: () => boolean;
}

const encoder = new TextEncoder();

function encodeText(value: string): Uint8Array {
  return encoder.encode(value);
}

/**
 * One row value as it appears in the archive. Timestamps keep millisecond
 * precision (ISO-8601 UTC); date-only columns stay `YYYY-MM-DD` so a reader does
 * not mistake them for an instant. JSON columns keep their object shape.
 */
function serializeValue(value: unknown, type: ExportColumnType): unknown {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) {
    return type === 'date' ? dateOnlyString(value) : value.toISOString();
  }
  return value;
}

/** Builds a row with the registry's column order — the JSON file's field order. */
function serializeRow(entity: ExportEntity, row: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const column of entity.columns) {
    out[column.name] = serializeValue(row[column.name], column.type);
  }
  return out;
}

function csvValues(entity: ExportEntity, row: Record<string, unknown>): unknown[] {
  return entity.columns.map((column) => serializeValue(row[column.name], column.type));
}

/**
 * Snapshot of per-entity row counts, computed in one round trip. The table
 * names are constants from the registry, never user input; the only interpolated
 * identifiers are quoted with double quotes.
 */
export async function countCustodyEntities(): Promise<CustodyExportEntitySummary[]> {
  const parts = EXPORT_ENTITIES.map(
    (entity) =>
      Prisma.sql`SELECT ${entity.key}::text AS entity_key, COUNT(*)::int AS row_count, ${
        entity.deletedColumn
          ? Prisma.raw(`COUNT(*) FILTER (WHERE "${entity.deletedColumn}" IS NOT NULL)::int`)
          : Prisma.raw('0::int')
      } AS deleted_rows FROM ${Prisma.raw(`"${entity.table}"`)}`,
  );

  const rows = await prisma.$queryRaw<CountRow[]>(Prisma.join(parts, ' UNION ALL '));
  const counts = new Map(rows.map((row) => [row.entity_key, row]));

  return EXPORT_ENTITIES.map((entity) => {
    const count = counts.get(entity.key);
    return {
      key: entity.key,
      table: entity.table,
      label: entity.label,
      rows: count?.row_count ?? 0,
      deletedRows: count?.deleted_rows ?? 0,
      restoreOrder: entity.restoreOrder,
    };
  });
}

/** Preview for the admin page (GET /api/admin/export). */
export async function getCustodyExportSummary(): Promise<CustodyExportSummary> {
  const entities = await countCustodyEntities();
  return {
    formatVersion: 1,
    custotalVersion: env.appVersion,
    generatedAt: new Date().toISOString(),
    entities,
    excluded: [...EXCLUDED_TABLES],
    totals: {
      entities: entities.length,
      rows: entities.reduce((sum, entity) => sum + entity.rows, 0),
      deletedRows: entities.reduce((sum, entity) => sum + entity.deletedRows, 0),
    },
  };
}

export function buildSchemaDocument(generatedAt: string): CustodySchemaDocument {
  return {
    formatVersion: 1,
    custotalVersion: env.appVersion,
    generatedAt,
    encoding: 'UTF-8',
    notes: [
      'JSON files are the authoritative copy: timestamps are ISO-8601 UTC with milliseconds, date-only columns are YYYY-MM-DD, JSON columns keep their object shape.',
      'CSV files are a spreadsheet convenience copy. They are not byte-faithful and must not be used for a restore.',
      'Restore tables in `restoreOrder`; every id is preserved, so references stay intact.',
      'Sessions and password-reset tokens are excluded by design. Users are included with their password hashes, so treat the archive like the database.',
    ],
    restoreOrder: [...EXPORT_ENTITIES]
      .sort((a, b) => a.restoreOrder - b.restoreOrder)
      .map((entity) => entity.table),
    tables: EXPORT_ENTITIES.map((entity) => ({
      key: entity.key,
      table: entity.table,
      label: entity.label,
      restoreOrder: entity.restoreOrder,
      primaryKey: 'id',
      columns: entity.columns.map((column) => ({ ...column })),
    })),
    excluded: EXCLUDED_TABLES.map((entry) => ({ ...entry })),
  };
}

async function* jsonEntry(
  entity: ExportEntity,
  progress: Progress,
  isAborted?: () => boolean,
): AsyncGenerator<Uint8Array> {
  yield encodeText('[');
  let first = true;
  let cursor: string | null = null;

  for (;;) {
    if (isAborted?.()) throw new ExportAbortedError();
    const rows = await entity.fetchBatch(cursor, EXPORT_BATCH_SIZE);
    if (rows.length === 0) break;

    let block = '';
    for (const row of rows) {
      block += `${first ? '\n' : ',\n'}${JSON.stringify(serializeRow(entity, row))}`;
      first = false;
      progress.rows += 1;
      if (entity.deletedColumn && row[entity.deletedColumn] != null) {
        progress.deletedRows += 1;
      }
    }
    yield encodeText(block);

    cursor = String(rows[rows.length - 1].id);
    if (rows.length < EXPORT_BATCH_SIZE) break;
  }

  yield encodeText(first ? ']\n' : '\n]\n');
}

async function* csvEntry(
  entity: ExportEntity,
  progress: Progress,
  isAborted?: () => boolean,
): AsyncGenerator<Uint8Array> {
  yield encodeText(
    toCsv(
      entity.columns.map((column) => column.name),
      [],
    ),
  );

  let cursor: string | null = null;
  for (;;) {
    if (isAborted?.()) throw new ExportAbortedError();
    const rows = await entity.fetchBatch(cursor, EXPORT_BATCH_SIZE);
    if (rows.length === 0) break;

    yield encodeText(
      toCsv(
        [],
        rows.map((row) => csvValues(entity, row)),
      ),
    );
    progress.rows += rows.length;

    cursor = String(rows[rows.length - 1].id);
    if (rows.length < EXPORT_BATCH_SIZE) break;
  }
}

/**
 * Assembles the archive and returns the manifest that was written into it.
 * Throws `ExportAbortedError` when the caller cancels mid-stream; the route then
 * ends the response (a truncated ZIP is detectable by its missing central
 * directory, which is the honest outcome).
 */
export async function streamCustodyArchive(
  options: CustodyArchiveOptions,
): Promise<CustodyExportManifest> {
  const zip = new ZipWriter({ write: options.write });
  const generatedAt = new Date().toISOString();
  const schema = buildSchemaDocument(generatedAt);

  const files: CustodyExportFile[] = [];
  const schemaEntry = await zip.addFile('schema.json', [
    encodeText(`${JSON.stringify(schema, null, 2)}\n`),
  ]);
  files.push({
    path: 'schema.json',
    kind: 'schema',
    bytes: schemaEntry.bytes,
    sha256: schemaEntry.sha256,
  });

  const entities: CustodyExportEntitySummary[] = [];

  for (const entity of EXPORT_ENTITIES) {
    const jsonProgress: Progress = { rows: 0, deletedRows: 0 };
    const jsonPath = entityFilePath(entity, 'json');
    const jsonEntryResult = await zip.addFile(
      jsonPath,
      jsonEntry(entity, jsonProgress, options.isAborted),
    );
    files.push({
      path: jsonPath,
      kind: 'json',
      bytes: jsonEntryResult.bytes,
      sha256: jsonEntryResult.sha256,
      rows: jsonProgress.rows,
    });

    const csvProgress: Progress = { rows: 0, deletedRows: 0 };
    const csvPath = entityFilePath(entity, 'csv');
    const csvEntryResult = await zip.addFile(
      csvPath,
      csvEntry(entity, csvProgress, options.isAborted),
    );
    files.push({
      path: csvPath,
      kind: 'csv',
      bytes: csvEntryResult.bytes,
      sha256: csvEntryResult.sha256,
      rows: csvProgress.rows,
    });

    entities.push({
      key: entity.key,
      table: entity.table,
      label: entity.label,
      rows: jsonProgress.rows,
      deletedRows: jsonProgress.deletedRows,
      restoreOrder: entity.restoreOrder,
    });
  }

  const manifest: CustodyExportManifest = {
    formatVersion: 1,
    custotalVersion: env.appVersion,
    generatedAt,
    entities,
    excluded: [...EXCLUDED_TABLES],
    totals: {
      entities: entities.length,
      rows: entities.reduce((sum, entity) => sum + entity.rows, 0),
      deletedRows: entities.reduce((sum, entity) => sum + entity.deletedRows, 0),
    },
    exportedBy: {
      id: options.exportedBy.id,
      name: options.exportedBy.name,
      email: options.exportedBy.email,
    },
    files,
  };

  const manifestEntry = await zip.addFile('manifest.json', [
    encodeText(`${JSON.stringify(manifest, null, 2)}\n`),
  ]);

  // SHA256SUMS covers every file including the manifest; the manifest cannot
  // contain its own hash, so it lists only the data entries and `schema.json`.
  const checksums = files
    .map((file) => `${file.sha256}  ${file.path}`)
    .concat(`${manifestEntry.sha256}  manifest.json`)
    .join('\n');
  await zip.addFile('SHA256SUMS', [encodeText(`${checksums}\n`)]);

  await zip.close();
  return manifest;
}
