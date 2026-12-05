// Unit tests for the restore-drill policy (src/operator/restore-drill.ts).
//
// The safety-relevant cases are the refusals: a scratch name that could reach
// the live database, a comparison that would pass an empty restore, and a
// sign-off that claims PASS for a mismatched row.
import { describe, expect, it } from 'vitest';
import {
  compareCounts,
  compareRow,
  formatSignOff,
  newestDump,
  parseCountTable,
  quarterOf,
  scratchDatabaseName,
  DEFAULT_SCRATCH_DATABASE,
  type DrillSignOff,
} from '../../../src/operator/restore-drill.ts';

const LIVE = 'custotal';

function signOff(overrides: Partial<DrillSignOff> = {}): DrillSignOff {
  return {
    completedAt: '2026-12-05T09:30:00.000Z',
    operator: 'alice',
    tag: 'v2.1.0',
    dumpName: 'custotal-2026-12-05T09-00-00-000Z.dump',
    sha256: 'a'.repeat(64),
    comparison: compareCounts(
      new Map([
        ['Account', 4],
        ['Contact', 9],
      ]),
      new Map([
        ['Account', 4],
        ['Contact', 9],
      ]),
    ),
    rowCheck: 'match',
    liveApiRunning: false,
    ...overrides,
  };
}

describe('scratchDatabaseName', () => {
  it('defaults to the documented scratch database', () => {
    expect(scratchDatabaseName(undefined, LIVE)).toBe(DEFAULT_SCRATCH_DATABASE);
    expect(scratchDatabaseName('   ', LIVE)).toBe(DEFAULT_SCRATCH_DATABASE);
  });

  it('accepts a caller-chosen name that carries the suffix', () => {
    expect(scratchDatabaseName('custotal2_restore_check', LIVE)).toBe('custotal2_restore_check');
  });

  it('refuses the application database', () => {
    expect(() => scratchDatabaseName(DEFAULT_SCRATCH_DATABASE, DEFAULT_SCRATCH_DATABASE)).toThrow(
      /refusing/,
    );
    expect(() => scratchDatabaseName('prod_restore_check', 'prod_restore_check')).toThrow(
      /refusing/,
    );
  });

  it('refuses names without the suffix or with an unsafe shape', () => {
    expect(() => scratchDatabaseName('custotal_copy', LIVE)).toThrow(/must end with/);
    expect(() => scratchDatabaseName('Custotal_restore_check', LIVE)).toThrow(/lower-case/);
    expect(() => scratchDatabaseName('custotal; drop database x_restore_check', LIVE)).toThrow(
      /lower-case/,
    );
    expect(() => scratchDatabaseName(`${'a'.repeat(60)}_restore_check`, LIVE)).toThrow(
      /longer than/,
    );
  });
});

describe('parseCountTable', () => {
  it('reads one row per table and ignores anything that is not one', () => {
    const output = [
      'Account|12',
      'Contact|48',
      '',
      'NOTICE: something',
      'Interaction|not-a-number',
      'Task|-2',
      'NoSeparatorHere',
    ].join('\n');
    const counts = parseCountTable(output);
    expect(counts.get('Account')).toBe(12);
    expect(counts.get('Contact')).toBe(48);
    expect(counts.size).toBe(2);
  });

  it('keeps a name that contains a pipe by splitting on the last one', () => {
    expect(parseCountTable('Odd|Name|3').get('Odd|Name')).toBe(3);
  });
});

describe('compareCounts', () => {
  it('passes an identical restore and totals both sides', () => {
    const comparison = compareCounts(
      new Map([
        ['Account', 4],
        ['Contact', 9],
      ]),
      new Map([
        ['Account', 4],
        ['Contact', 9],
      ]),
    );
    expect(comparison.ok).toBe(true);
    expect(comparison.tables).toBe(2);
    expect(comparison.liveRows).toBe(13);
    expect(comparison.restoredRows).toBe(13);
  });

  it('reports a row-count mismatch with both values', () => {
    const comparison = compareCounts(new Map([['Contact', 9]]), new Map([['Contact', 8]]));
    expect(comparison.ok).toBe(false);
    expect(comparison.mismatched).toEqual([{ table: 'Contact', live: 9, restored: 8 }]);
  });

  it('reports a table missing after restore and a table the dump invented', () => {
    const comparison = compareCounts(
      new Map([
        ['Account', 4],
        ['Task', 7],
      ]),
      new Map([['Account', 4]]),
    );
    expect(comparison.ok).toBe(false);
    expect(comparison.missing).toEqual(['Task']);

    const invented = compareCounts(new Map([['Account', 4]]), new Map([['Ghost', 1]]));
    expect(invented.added).toEqual(['Ghost']);
  });

  it('never passes an empty comparison', () => {
    const comparison = compareCounts(new Map(), new Map());
    expect(comparison.empty).toBe(true);
    expect(comparison.ok).toBe(false);
  });
});

describe('newestDump', () => {
  it('picks the newest timestamped dump and ignores partials and other files', () => {
    const newest = newestDump([
      { name: 'custotal-2026-12-01T02-00-00-000Z.dump', mtimeMs: 100 },
      { name: 'custotal-2026-12-02T02-00-00-000Z.dump', mtimeMs: 200 },
      { name: '.custotal-2026-12-03T02-00-00-000Z.dump.part', mtimeMs: 300 },
      { name: 'restore-check.sql', mtimeMs: 400 },
    ]);
    expect(newest?.name).toBe('custotal-2026-12-02T02-00-00-000Z.dump');
  });

  it('breaks an mtime tie on the name and returns undefined when nothing matches', () => {
    expect(
      newestDump([
        { name: 'custotal-2026-12-02T02-00-00-000Z.dump', mtimeMs: 200 },
        { name: 'custotal-2026-12-03T02-00-00-000Z.dump', mtimeMs: 200 },
      ])?.name,
    ).toBe('custotal-2026-12-03T02-00-00-000Z.dump');
    expect(newestDump([])).toBeUndefined();
  });
});

describe('compareRow', () => {
  it('distinguishes a match, a mismatch and an empty database', () => {
    expect(compareRow('id|Ada|Lovelace', 'id|Ada|Lovelace')).toBe('match');
    expect(compareRow('id|Ada', 'id|Grace')).toBe('mismatch');
    expect(compareRow('', '  ')).toBe('empty');
  });
});

describe('quarterOf', () => {
  it('maps an ISO date to its quarter', () => {
    expect(quarterOf('2026-12-05T09:30:00.000Z')).toBe('2026-Q4');
    expect(quarterOf('2027-01-01T00:00:00.000Z')).toBe('2027-Q1');
    expect(quarterOf('not-a-date')).toBe('unknown');
  });
});

describe('formatSignOff', () => {
  it('prints the evidence and a paste-ready log row for a passing drill', () => {
    const { passed, text } = formatSignOff(signOff());
    expect(passed).toBe(true);
    expect(text).toContain('Restore drill — 2026-12-05T09:30:00.000Z');
    expect(text).toContain('operator  : alice');
    expect(text).toContain('v2.1.0');
    expect(text).toContain(`sha256    : ${'a'.repeat(64)}`);
    expect(text).toContain('tables: 2 compared, 13 rows live / 13 rows restored');
    expect(text).toContain('result    : PASS');
    expect(text).toContain('| 2026-Q4 | 2026-12-05 | alice | v2.1.0 |');
  });

  it('fails on a row mismatch even when the counts agree', () => {
    const { passed, text } = formatSignOff(signOff({ rowCheck: 'mismatch' }));
    expect(passed).toBe(false);
    expect(text).toContain('result    : FAIL');
  });

  it('fails an empty database, because a schema-only drill proves nothing about the data', () => {
    const { passed, text } = formatSignOff(signOff({ rowCheck: 'empty' }));
    expect(passed).toBe(false);
    expect(text).toContain('no Contact row to compare');
    expect(text).toContain('result    : FAIL');
  });

  it('names the mismatched tables and notes a running API', () => {
    const { passed, text } = formatSignOff(
      signOff({
        liveApiRunning: true,
        comparison: compareCounts(new Map([['Contact', 9]]), new Map([['Contact', 8]])),
      }),
    );
    expect(passed).toBe(false);
    expect(text).toContain('Contact: live 9, restored 8');
    expect(text).toContain('stop the API for an exact comparison');
  });
});
