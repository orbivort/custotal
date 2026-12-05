// TEST-ONLY restore loader for the custody export round-trip.
//
// Production restores stay on the documented `pg_dump` path (operator kit, P0
// item 3); this loader exists so CI can prove that an archive is sufficient to
// rebuild the database row for row. It deliberately reads `schema.json` instead
// of importing the API registry: the archive must be self-describing, and a
// loader that needed Custotal's own code would not prove that.
import type { PrismaClient } from '../../src/generated/prisma/client.ts';
import { unzip } from './unzip.ts';

interface SchemaColumn {
  name: string;
  type: string;
}

interface SchemaTable {
  key: string;
  table: string;
  restoreOrder: number;
  columns: SchemaColumn[];
}

interface SchemaDocument {
  tables: SchemaTable[];
  restoreOrder: string[];
}

/** Structural view of a Prisma delegate; avoids the generated overload maze. */
interface CreateManyDelegate {
  createMany(args: { data: Record<string, unknown>[] }): Promise<{ count: number }>;
}

function delegateFor(db: PrismaClient, table: string): CreateManyDelegate {
  switch (table) {
    case 'Stage':
      return db.stage as unknown as CreateManyDelegate;
    case 'User':
      return db.user as unknown as CreateManyDelegate;
    case 'Account':
      return db.account as unknown as CreateManyDelegate;
    case 'Contact':
      return db.contact as unknown as CreateManyDelegate;
    case 'ContactAccountLink':
      return db.contactAccountLink as unknown as CreateManyDelegate;
    case 'Opportunity':
      return db.opportunity as unknown as CreateManyDelegate;
    case 'Task':
      return db.task as unknown as CreateManyDelegate;
    case 'TaskCompletion':
      return db.taskCompletion as unknown as CreateManyDelegate;
    case 'Interaction':
      return db.interaction as unknown as CreateManyDelegate;
    case 'StageHistory':
      return db.stageHistory as unknown as CreateManyDelegate;
    case 'ImportMappingTemplate':
      return db.importMappingTemplate as unknown as CreateManyDelegate;
    case 'AuditEvent':
      return db.auditEvent as unknown as CreateManyDelegate;
    default:
      throw new Error(`No restore delegate for table ${table}.`);
  }
}

/** JSON value -> value Prisma accepts for the declared column type. */
function coerce(value: unknown, column: SchemaColumn): unknown {
  if (value === null || value === undefined) return null;
  switch (column.type) {
    case 'timestamp':
      return new Date(String(value));
    case 'date':
      return new Date(`${String(value)}T00:00:00.000Z`);
    case 'integer':
      return Number(value);
    case 'boolean':
      return Boolean(value);
    default:
      return value;
  }
}

export interface RestoreResult {
  /** Rows inserted per table, keyed by quoted table name. */
  counts: Map<string, number>;
}

/**
 * Rebuilds every table in the archive, in the restore order it declares.
 * Requires an empty schema (the acceptance test truncates first), so a
 * duplicate-key failure is a genuine signal, not something to upsert over.
 */
export async function restoreCustodyArchive(
  db: PrismaClient,
  archive: Buffer,
): Promise<RestoreResult> {
  const files = unzip(archive);
  const schemaFile = files.get('schema.json');
  if (!schemaFile) throw new Error('The archive has no schema.json.');

  const schema = JSON.parse(schemaFile.toString('utf8')) as SchemaDocument;
  const byTable = new Map(schema.tables.map((table) => [table.table, table]));
  const counts = new Map<string, number>();

  for (const tableName of schema.restoreOrder) {
    const table = byTable.get(tableName);
    if (!table) throw new Error(`schema.json has no definition for ${tableName}.`);

    const json = files.get(`entities/${table.key}.json`);
    if (!json) throw new Error(`The archive has no entities/${table.key}.json.`);

    const rows = JSON.parse(json.toString('utf8')) as Record<string, unknown>[];
    const data = rows.map((row) => {
      const record: Record<string, unknown> = {};
      for (const column of table.columns) {
        record[column.name] = coerce(row[column.name], column);
      }
      return record;
    });

    const delegate = delegateFor(db, table.table);
    let inserted = 0;
    for (let offset = 0; offset < data.length; offset += 500) {
      const chunk = data.slice(offset, offset + 500);
      const result = await delegate.createMany({ data: chunk });
      inserted += result.count;
    }
    counts.set(table.table, inserted);
  }

  return { counts };
}
