// Demo-build custody export (VITE_ENABLE_MOCKS).
//
// This is a smaller, honest sibling of `apps/api/src/services/custody-export-service.ts`:
// the same file layout, manifest and checksum promises, applied to the mock
// dataset. Two tables the demo does not model (TaskCompletion and Session-class
// ephemera) are reported with zero rows rather than invented ones, and contact–
// account links are derived from the nested `accountLinks` array because the
// mock stores them inside the contact.
//
// The API's registry is not importable from the SPA (apps never import each
// other), so the column lists are restated here. They describe the demo's own
// payloads and are not a wire contract.
import type {
  CustodyExportEntitySummary,
  CustodyExportFile,
  CustodyExportManifest,
  CustodyExportSummary,
  User,
} from '@custotal/contracts/domain';
import type { DB } from './db/store';
import { createZip, type ZipFileInput } from './zip';

interface MockEntity {
  key: string;
  table: string;
  label: string;
  restoreOrder: number;
  columns: string[];
  /** Column marking a soft delete, when the mock models one. */
  deletedColumn?: string;
  rows: (db: DB) => Record<string, unknown>[];
}

const encoder = new TextEncoder();

function pick(row: Record<string, unknown>, columns: string[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const column of columns) out[column] = row[column] ?? null;
  return out;
}

function sortedRows(rows: Record<string, unknown>[]): Record<string, unknown>[] {
  return [...rows].sort((a, b) => String(a.id).localeCompare(String(b.id)));
}

/** Formula-injection guard, identical to the API's `csvCell`. */
const CSV_FORMULA_PREFIX = /^[=+\-@\t\r]/;

function csvCell(value: unknown): string {
  if (value === null || value === undefined) return '';
  const raw =
    typeof value === 'string'
      ? value
      : typeof value === 'object'
        ? JSON.stringify(value)
        : String(value);
  const guarded = CSV_FORMULA_PREFIX.test(raw) ? `'${raw}` : raw;
  return /[",\r\n]/.test(guarded) ? `"${guarded.replace(/"/g, '""')}"` : guarded;
}

function toCsv(columns: string[], rows: Record<string, unknown>[]): string {
  const lines = [columns.map(csvCell).join(',')];
  for (const row of rows) {
    lines.push(columns.map((column) => csvCell(row[column])).join(','));
  }
  return `${lines.join('\r\n')}\r\n`;
}

async function sha256(bytes: Uint8Array): Promise<string> {
  // Copy into an ArrayBuffer-backed view: `crypto.subtle` rejects views over a
  // SharedArrayBuffer, which is all TS can infer from a bare Uint8Array.
  const digest = await crypto.subtle.digest('SHA-256', Uint8Array.from(bytes).buffer);
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

/** Demo entities, in the API's key order and restore order. */
const MOCK_ENTITIES: readonly MockEntity[] = [
  {
    key: 'stage',
    table: 'Stage',
    label: 'Pipeline stages',
    restoreOrder: 1,
    columns: ['id', 'name', 'order', 'winProbability', 'classification'],
    rows: (db) => db.stages.map((stage) => ({ ...stage })),
  },
  {
    key: 'user',
    table: 'User',
    label: 'Users',
    restoreOrder: 2,
    // The mock user carries no credential material at all — the demo archive is
    // therefore safe to publish, unlike a real one (which includes bcrypt hashes).
    columns: ['id', 'name', 'email', 'role', 'mustChangePassword'],
    rows: (db) => db.users.map((user) => ({ ...user })),
  },
  {
    key: 'account',
    table: 'Account',
    label: 'Accounts',
    restoreOrder: 3,
    deletedColumn: 'deletedAt',
    columns: [
      'id',
      'name',
      'industry',
      'website',
      'phone',
      'billingAddress',
      'ownerId',
      'notes',
      'createdAt',
      'createdBy',
      'updatedAt',
      'updatedBy',
      'deletedAt',
    ],
    rows: (db) => db.accounts.map((account) => ({ ...account })),
  },
  {
    key: 'contact',
    table: 'Contact',
    label: 'Contacts',
    restoreOrder: 4,
    deletedColumn: 'deletedAt',
    columns: [
      'id',
      'firstName',
      'lastName',
      'email',
      'phone',
      'jobTitle',
      'company',
      'address',
      'notes',
      'status',
      'createdAt',
      'createdBy',
      'updatedAt',
      'updatedBy',
      'deletedAt',
    ],
    rows: (db) => db.contacts.map((contact) => ({ ...contact })),
  },
  {
    key: 'contact-account-link',
    table: 'ContactAccountLink',
    label: 'Contact–account links',
    restoreOrder: 5,
    columns: ['id', 'contactId', 'accountId', 'primary', 'role'],
    // The mock nests links on the contact, so they are projected into their own
    // table here — the archive shape must not depend on that storage detail.
    rows: (db) =>
      db.contacts.flatMap((contact) =>
        contact.accountLinks.map((link) => ({
          id: `link-${contact.id}-${link.accountId}`,
          contactId: contact.id,
          accountId: link.accountId,
          primary: link.primary,
          role: link.role,
        })),
      ),
  },
  {
    key: 'opportunity',
    table: 'Opportunity',
    label: 'Opportunities',
    restoreOrder: 6,
    deletedColumn: 'deletedAt',
    columns: [
      'id',
      'name',
      'contactId',
      'accountId',
      'valueMinor',
      'currency',
      'expectedCloseDate',
      'stageId',
      'probability',
      'probabilityManual',
      'ownerId',
      'description',
      'lossReason',
      'closedAt',
      'closedBy',
      'createdAt',
      'createdBy',
      'updatedAt',
      'updatedBy',
      'deletedAt',
    ],
    rows: (db) => db.opportunities.map((opportunity) => ({ ...opportunity })),
  },
  {
    key: 'task',
    table: 'Task',
    label: 'Tasks',
    restoreOrder: 7,
    deletedColumn: 'deletedAt',
    columns: [
      'id',
      'title',
      'description',
      'dueDate',
      'priority',
      'status',
      'assigneeId',
      'contactId',
      'accountId',
      'opportunityId',
      'completedAt',
      'completedBy',
      'deletedAt',
      'createdAt',
      'createdBy',
      'updatedAt',
      'updatedBy',
    ],
    rows: (db) => db.tasks.map((task) => ({ ...task })),
  },
  {
    key: 'task-completion',
    table: 'TaskCompletion',
    label: 'Task completion history',
    restoreOrder: 8,
    columns: ['id', 'taskId', 'completedAt', 'completedBy'],
    // Not modelled by the demo: reported as empty, never fabricated.
    rows: () => [],
  },
  {
    key: 'interaction',
    table: 'Interaction',
    label: 'Interactions',
    restoreOrder: 9,
    deletedColumn: 'deletedAt',
    columns: [
      'id',
      'type',
      'dateTime',
      'channel',
      'direction',
      'summary',
      'contactId',
      'accountId',
      'opportunityId',
      'taskId',
      'responsibleUserId',
      'createdAt',
      'createdBy',
      'updatedAt',
      'updatedBy',
      'deletedAt',
    ],
    rows: (db) => db.interactions.map((interaction) => ({ ...interaction })),
  },
  {
    key: 'stage-history',
    table: 'StageHistory',
    label: 'Stage history',
    restoreOrder: 10,
    columns: ['id', 'opportunityId', 'fromStageId', 'toStageId', 'userId', 'timestamp'],
    rows: (db) => db.stageHistory.map((entry) => ({ ...entry })),
  },
  {
    key: 'import-mapping-template',
    table: 'ImportMappingTemplate',
    label: 'Import mapping templates',
    restoreOrder: 11,
    columns: ['id', 'entity', 'name', 'mapping', 'ownerColumn', 'createdAt', 'updatedAt'],
    rows: (db) => db.importMappings.map((template) => ({ ...template })),
  },
  {
    key: 'audit-event',
    table: 'AuditEvent',
    label: 'Audit trail',
    restoreOrder: 12,
    columns: [
      'id',
      'timestamp',
      'actorId',
      'actorName',
      'actorEmail',
      'action',
      'entity',
      'entityId',
      'before',
      'after',
      'requestId',
      'ip',
    ],
    rows: (db) => db.auditEvents.map((event) => ({ ...event })),
  },
];

/** Tables the demo leaves out, mirroring the API's exclusion list. */
const EXCLUDED = [
  {
    table: 'Session',
    reason: 'Live sign-in sessions. A restored instance asks everyone to sign in again.',
  },
  {
    table: 'PasswordResetToken',
    reason: 'Short-lived reset and invitation tokens; they must never leave the database.',
  },
];

function entitySummaries(db: DB): CustodyExportEntitySummary[] {
  return MOCK_ENTITIES.map((entity) => {
    const rows = sortedRows(entity.rows(db).map((row) => pick(row, entity.columns)));
    return {
      key: entity.key,
      table: entity.table,
      label: entity.label,
      rows: rows.length,
      deletedRows: entity.deletedColumn
        ? rows.filter((row) => row[entity.deletedColumn!] != null).length
        : 0,
      restoreOrder: entity.restoreOrder,
    };
  });
}

/** Preview payload for GET /api/admin/export in the demo. */
export function custodySummary(db: DB): CustodyExportSummary {
  const entities = entitySummaries(db);
  return {
    formatVersion: 1,
    custotalVersion: __APP_VERSION__,
    generatedAt: new Date().toISOString(),
    entities,
    excluded: EXCLUDED,
    totals: {
      entities: entities.length,
      rows: entities.reduce((sum, entity) => sum + entity.rows, 0),
      deletedRows: entities.reduce((sum, entity) => sum + entity.deletedRows, 0),
    },
  };
}

/** Heuristic column type for the demo's schema.json (the API has exact metadata). */
function mockType(column: string, sample: unknown): string {
  if (column === 'id' || column.endsWith('Id') || column === 'actorId') return 'uuid';
  if (column === 'expectedCloseDate' || column === 'dueDate') return 'date';
  if (column === 'timestamp' || column.endsWith('At') || column === 'dateTime') return 'timestamp';
  if (column === 'mapping' || column === 'before' || column === 'after') return 'json';
  if (typeof sample === 'number') return 'integer';
  if (typeof sample === 'boolean') return 'boolean';
  return 'text';
}

function schemaDocument(rowsByKey: Map<string, Record<string, unknown>[]>): string {
  const tables = MOCK_ENTITIES.map((entity) => {
    const rows = rowsByKey.get(entity.key) ?? [];
    return {
      key: entity.key,
      table: entity.table,
      label: entity.label,
      restoreOrder: entity.restoreOrder,
      primaryKey: 'id',
      columns: entity.columns.map((name) => {
        const sample = rows.find((row) => row[name] != null)?.[name];
        return {
          name,
          type: mockType(name, sample),
          nullable: rows.some((row) => row[name] == null),
        };
      }),
    };
  });
  return JSON.stringify(
    {
      formatVersion: 1,
      custotalVersion: __APP_VERSION__,
      generatedAt: new Date().toISOString(),
      encoding: 'UTF-8',
      notes: [
        'Demo build: generated from the synthetic mock workspace, not a real database.',
        'JSON files are the authoritative copy; CSV files are a spreadsheet convenience copy.',
        'Restore tables in `restoreOrder`; every id is preserved.',
      ],
      restoreOrder: MOCK_ENTITIES.map((entity) => entity.table),
      tables,
      excluded: EXCLUDED,
    },
    null,
    2,
  );
}

export interface MockArchive {
  blob: Blob;
  filename: string;
}

/** Assembles the demo archive (stored ZIP, real manifest, real SHA-256 hashes). */
export async function custodyArchive(db: DB, exportedBy: User): Promise<MockArchive> {
  const rowsByKey = new Map<string, Record<string, unknown>[]>();
  for (const entity of MOCK_ENTITIES) {
    rowsByKey.set(entity.key, sortedRows(entity.rows(db).map((row) => pick(row, entity.columns))));
  }

  const files: ZipFileInput[] = [];
  const manifestFiles: CustodyExportFile[] = [];

  const schema = encoder.encode(`${schemaDocument(rowsByKey)}\n`);
  files.push({ path: 'schema.json', data: schema });
  manifestFiles.push({
    path: 'schema.json',
    kind: 'schema',
    bytes: schema.length,
    sha256: await sha256(schema),
  });

  const entities: CustodyExportEntitySummary[] = [];

  for (const entity of MOCK_ENTITIES) {
    const rows = rowsByKey.get(entity.key) ?? [];

    const jsonBytes = encoder.encode(
      `[${rows.map((row) => `\n${JSON.stringify(row)}`).join(',')}${rows.length ? '\n' : ''}]\n`,
    );
    const jsonPath = `entities/${entity.key}.json`;
    files.push({ path: jsonPath, data: jsonBytes });
    manifestFiles.push({
      path: jsonPath,
      kind: 'json',
      bytes: jsonBytes.length,
      sha256: await sha256(jsonBytes),
      rows: rows.length,
    });

    const csvBytes = encoder.encode(toCsv(entity.columns, rows));
    const csvPath = `entities/${entity.key}.csv`;
    files.push({ path: csvPath, data: csvBytes });
    manifestFiles.push({
      path: csvPath,
      kind: 'csv',
      bytes: csvBytes.length,
      sha256: await sha256(csvBytes),
      rows: rows.length,
    });

    entities.push({
      key: entity.key,
      table: entity.table,
      label: entity.label,
      rows: rows.length,
      deletedRows: entity.deletedColumn
        ? rows.filter((row) => row[entity.deletedColumn!] != null).length
        : 0,
      restoreOrder: entity.restoreOrder,
    });
  }

  const manifest: CustodyExportManifest = {
    formatVersion: 1,
    custotalVersion: __APP_VERSION__,
    generatedAt: new Date().toISOString(),
    entities,
    excluded: EXCLUDED,
    totals: {
      entities: entities.length,
      rows: entities.reduce((sum, entity) => sum + entity.rows, 0),
      deletedRows: entities.reduce((sum, entity) => sum + entity.deletedRows, 0),
    },
    exportedBy: { id: exportedBy.id, name: exportedBy.name, email: exportedBy.email },
    files: manifestFiles,
  };

  const manifestBytes = encoder.encode(`${JSON.stringify(manifest, null, 2)}\n`);
  files.push({ path: 'manifest.json', data: manifestBytes });
  const manifestHash = await sha256(manifestBytes);

  const checksums = [
    ...manifestFiles.map((file) => `${file.sha256}  ${file.path}`),
    `${manifestHash}  manifest.json`,
  ].join('\n');
  files.push({ path: 'SHA256SUMS', data: encoder.encode(`${checksums}\n`) });

  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  return {
    blob: createZip(files),
    filename: `custotal-custody-${stamp}-v1.zip`,
  };
}
