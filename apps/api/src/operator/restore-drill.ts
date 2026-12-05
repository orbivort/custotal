// Pure helpers for the scripted restore drill (scripts/restore-drill.ts).
//
// The drill proves that a dump restores — not that a file exists. It restores
// the newest dump into a scratch database next to the live one, compares every
// table's row count and one record's content, and prints a sign-off block that
// is pasted into docs/restore-drill-log.md. The parts that decide anything
// (which scratch name is safe, what a mismatch is, what the record says) live
// here so they are unit-tested without Docker, PostgreSQL or a dump.
//
// The safety rule this module exists to enforce: a drill may never name the
// application database. Every scratch name must carry the `_restore_check`
// suffix and a conservative identifier shape, so a typo cannot make
// `pg_restore`/`dropdb` target the live database.

export const SCRATCH_SUFFIX = '_restore_check';
export const DEFAULT_SCRATCH_DATABASE = `custotal${SCRATCH_SUFFIX}`;

/** PostgreSQL's identifier limit (NAMEDATALEN - 1). */
const MAX_IDENTIFIER_LENGTH = 63;

/**
 * The scratch database name to use, validated before anything destructive runs.
 * Throws with an operator-facing message when the name is unsafe.
 */
export function scratchDatabaseName(requested: string | undefined, liveDatabase: string): string {
  const name =
    requested === undefined || requested.trim() === ''
      ? DEFAULT_SCRATCH_DATABASE
      : requested.trim();

  if (name.length > MAX_IDENTIFIER_LENGTH) {
    throw new Error(
      `scratch database name is longer than ${MAX_IDENTIFIER_LENGTH} characters: ${name}`,
    );
  }
  if (!/^[a-z_][a-z0-9_]*$/.test(name)) {
    throw new Error(
      `scratch database name must be lower-case letters, digits and underscores, starting with a letter or underscore: ${name}`,
    );
  }
  if (!name.endsWith(SCRATCH_SUFFIX)) {
    throw new Error(`scratch database name must end with ${SCRATCH_SUFFIX}: ${name}`);
  }
  if (name === liveDatabase) {
    throw new Error(`refusing to drill against the application database (${liveDatabase})`);
  }
  return name;
}

/* -------------------------------------------------------------------------- */
/* Row-count comparison                                                       */
/* -------------------------------------------------------------------------- */

export interface CountComparison {
  /** Tables present in both databases. */
  readonly tables: number;
  /** Total rows across those tables on the live side. */
  readonly liveRows: number;
  readonly restoredRows: number;
  /** Present live, missing after restore. */
  readonly missing: readonly string[];
  /** Present after restore, never seen live (a table the dump invented). */
  readonly added: readonly string[];
  readonly mismatched: readonly {
    readonly table: string;
    readonly live: number;
    readonly restored: number;
  }[];
  readonly empty: boolean;
  readonly ok: boolean;
}

/**
 * Parses `psql -tA` output of the runbook's count query: one `table|rows` line
 * per base table. Anything that is not such a line (a notice, a blank, a
 * truncated row) is ignored rather than turned into a phantom table.
 */
export function parseCountTable(output: string): Map<string, number> {
  const counts = new Map<string, number>();
  for (const line of output.split(/\r?\n/)) {
    const separator = line.lastIndexOf('|');
    if (separator === -1) continue;
    const table = line.slice(0, separator).trim();
    const rows = Number(line.slice(separator + 1).trim());
    if (table === '' || !Number.isInteger(rows) || rows < 0) continue;
    counts.set(table, rows);
  }
  return counts;
}

export function compareCounts(
  live: ReadonlyMap<string, number>,
  restored: ReadonlyMap<string, number>,
): CountComparison {
  const tables = new Set([...live.keys(), ...restored.keys()]);
  const missing: string[] = [];
  const added: string[] = [];
  const mismatched: { table: string; live: number; restored: number }[] = [];
  let liveRows = 0;
  let restoredRows = 0;
  let compared = 0;

  for (const table of [...tables].sort()) {
    const liveCount = live.get(table);
    const restoredCount = restored.get(table);
    if (liveCount === undefined && restoredCount !== undefined) {
      added.push(table);
      continue;
    }
    if (liveCount !== undefined && restoredCount === undefined) {
      missing.push(table);
      continue;
    }
    if (liveCount === undefined || restoredCount === undefined) continue;
    compared += 1;
    liveRows += liveCount;
    restoredRows += restoredCount;
    if (liveCount !== restoredCount) {
      mismatched.push({ table, live: liveCount, restored: restoredCount });
    }
  }

  const empty = compared === 0;
  return {
    tables: compared,
    liveRows,
    restoredRows,
    missing,
    added,
    mismatched,
    empty,
    ok: !empty && missing.length === 0 && added.length === 0 && mismatched.length === 0,
  };
}

/* -------------------------------------------------------------------------- */
/* Dump selection                                                             */
/* -------------------------------------------------------------------------- */

export interface DumpFile {
  readonly name: string;
  readonly mtimeMs: number;
}

/**
 * The newest `custotal-*.dump` — the same shape both backup paths produce. A
 * `.part` file (a dump still being written) is deliberately invisible.
 */
export function newestDump(files: readonly DumpFile[]): DumpFile | undefined {
  let newest: DumpFile | undefined;
  for (const file of files) {
    if (!/^custotal-.+\.dump$/.test(file.name)) continue;
    if (newest === undefined || file.mtimeMs > newest.mtimeMs) newest = file;
    else if (file.mtimeMs === newest.mtimeMs && file.name > newest.name) newest = file;
  }
  return newest;
}

/* -------------------------------------------------------------------------- */
/* Spot check and sign-off                                                    */
/* -------------------------------------------------------------------------- */

export type RowCheck = 'match' | 'mismatch' | 'empty';

/** One spot-checked record, compared as the `psql -tA` text both sides printed. */
export function compareRow(live: string, restored: string): RowCheck {
  const left = live.trim();
  const right = restored.trim();
  if (left === '' && right === '') return 'empty';
  return left === right ? 'match' : 'mismatch';
}

export interface DrillSignOff {
  /** ISO-8601 completion time. */
  readonly completedAt: string;
  readonly operator: string;
  /** `CUSTOTAL_TAG`, or the digest/`local` when it cannot be read. */
  readonly tag: string;
  readonly dumpName: string;
  readonly sha256: string;
  readonly comparison: CountComparison;
  readonly rowCheck: RowCheck;
  /** True when the API was serving during the drill: counts are a snapshot. */
  readonly liveApiRunning: boolean;
}

export function quarterOf(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return 'unknown';
  return `${date.getUTCFullYear()}-Q${Math.floor(date.getUTCMonth() / 3) + 1}`;
}

function describeComparison(comparison: CountComparison): string {
  if (comparison.empty) return 'no comparable tables (is the database empty?)';
  const total = `tables: ${comparison.tables} compared, ${comparison.liveRows} rows live / ${comparison.restoredRows} rows restored`;
  const problems: string[] = [];
  if (comparison.missing.length > 0)
    problems.push(`missing after restore: ${comparison.missing.join(', ')}`);
  if (comparison.added.length > 0)
    problems.push(`unknown after restore: ${comparison.added.join(', ')}`);
  for (const mismatch of comparison.mismatched) {
    problems.push(`${mismatch.table}: live ${mismatch.live}, restored ${mismatch.restored}`);
  }
  return problems.length === 0 ? total : `${total}\n  problems  : ${problems.join('; ')}`;
}

/**
 * The printed evidence: a human-readable block plus one Markdown table row for
 * docs/restore-drill-log.md. `passed` is derived, never supplied.
 */
export function formatSignOff(signOff: DrillSignOff): {
  readonly passed: boolean;
  readonly text: string;
} {
  // An empty spot check is not a pass: it proves the schema restored, not that
  // the data did. The runbook says the same — seed synthetic records first.
  const passed = signOff.comparison.ok && signOff.rowCheck === 'match';
  const operator = signOff.operator === '' ? 'unknown' : signOff.operator;
  const apiNote = signOff.liveApiRunning
    ? 'running (live counts are a snapshot; stop the API for an exact comparison)'
    : 'stopped (exact comparison)';
  const rowNote =
    signOff.rowCheck === 'empty'
      ? 'empty — no Contact row to compare; seed synthetic data before recording this drill'
      : signOff.rowCheck;

  const text = [
    `Restore drill — ${signOff.completedAt}`,
    `  operator  : ${operator}`,
    `  image tag : ${signOff.tag}`,
    `  dump      : ${signOff.dumpName}`,
    `  sha256    : ${signOff.sha256}`,
    `  ${describeComparison(signOff.comparison)}`,
    `  spot check: ${rowNote}`,
    `  api       : ${apiNote}`,
    `  result    : ${passed ? 'PASS' : 'FAIL'}`,
    '',
    'Log row (paste into docs/restore-drill-log.md):',
    `| ${quarterOf(signOff.completedAt)} | ${signOff.completedAt.slice(0, 10)} | ${operator} | ${signOff.tag} | ${signOff.dumpName} | ${signOff.sha256} | ${signOff.comparison.tables} | ${passed ? 'PASS' : 'FAIL'} |`,
  ].join('\n');

  return { passed, text };
}
