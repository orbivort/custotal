// Component tests for the presentational blocks of the custody export page.
//
// Each block is rendered on its own: they take a `CustodyExportSummary` prop and
// hold no state, so no API mock is needed. `ContentsTable` picks its element tree
// from `useMediaQuery`, and jsdom ships no `matchMedia` — every case stubs it so
// both branches (desktop table, stacked phone rows) are mounted deliberately
// instead of relying on the absent-API default.
import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CustodyExportSummary } from '@custotal/contracts/domain';
import { ContentsTable, Omissions, Stat, VerificationStrip } from './CustodyExportSections';

/** The one query `ContentsTable` reads; everything else stays false. */
const WIDE_QUERY = '(min-width: 1024px)';

/**
 * jsdom has no `matchMedia`, so the stub chooses the branch: `true` mounts the
 * desktop table, `false` the stacked phone rows.
 */
function stubMedia(wide: boolean): void {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query === WIDE_QUERY ? wide : false,
    media: query,
    onchange: null,
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  }));
}

const GENERATED_AT = '2026-12-05T09:31:07.123Z';

/** Same formatter as the verification strip, so no locale detail is hardcoded. */
const SNAPSHOT_FORMAT = new Intl.DateTimeFormat('en-US', {
  dateStyle: 'medium',
  timeStyle: 'medium',
});

function summary(overrides: Partial<CustodyExportSummary> = {}): CustodyExportSummary {
  return {
    formatVersion: 1,
    custotalVersion: '2.0.0',
    generatedAt: GENERATED_AT,
    entities: [
      {
        key: 'contact',
        table: 'Contact',
        label: 'Contacts',
        rows: 12345,
        deletedRows: 7,
        restoreOrder: 4,
      },
      {
        key: 'stage',
        table: 'Stage',
        label: 'Pipeline stages',
        rows: 9,
        deletedRows: 0,
        restoreOrder: 1,
      },
    ],
    excluded: [
      {
        table: 'Session',
        reason: 'Live sign-in sessions. A restored instance asks everyone to sign in again.',
      },
      {
        table: 'PasswordResetToken',
        reason: 'Single-use reset links. A restored instance issues new ones.',
      },
    ],
    totals: { entities: 2, rows: 12354, deletedRows: 7 },
    ...overrides,
  };
}

/** A summary whose trash is empty, so the "—" placeholders are rendered. */
function emptyTrashSummary(): CustodyExportSummary {
  return summary({
    entities: [
      {
        key: 'stage',
        table: 'Stage',
        label: 'Pipeline stages',
        rows: 9,
        deletedRows: 0,
        restoreOrder: 1,
      },
    ],
    totals: { entities: 1, rows: 9, deletedRows: 0 },
  });
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('ContentsTable — desktop table', () => {
  function renderWide(data = summary()) {
    stubMedia(true);
    return render(<ContentsTable summary={data} />);
  }

  it('renders the four columns and one body row per entity', () => {
    renderWide();

    expect(screen.getByRole('table')).toBeInTheDocument();
    for (const label of ['Entity', 'Rows', 'In trash', 'Restore']) {
      expect(screen.getByRole('columnheader', { name: label })).toBeInTheDocument();
    }
    // Header row + two body rows + totals row.
    expect(screen.getAllByRole('row')).toHaveLength(4);
    // The caption carries the table's accessible name.
    expect(screen.getByText(/Archive contents by entity/)).toBeInTheDocument();
  });

  it('prints label, machine key, formatted counts and restore order per row', () => {
    renderWide();

    const contacts = screen.getByText('contact').closest('tr');
    expect(contacts).not.toBeNull();
    expect(within(contacts as HTMLElement).getByText('Contacts')).toBeInTheDocument();
    // 12345 is grouped, not printed raw.
    expect(within(contacts as HTMLElement).getByText('12,345')).toBeInTheDocument();
    expect(within(contacts as HTMLElement).getByText('7')).toBeInTheDocument();
    expect(within(contacts as HTMLElement).getByText('#4')).toBeInTheDocument();

    const stages = screen.getByText('stage').closest('tr');
    expect(stages).not.toBeNull();
    expect(within(stages as HTMLElement).getByText('Pipeline stages')).toBeInTheDocument();
    expect(within(stages as HTMLElement).getByText('9')).toBeInTheDocument();
    // A clean entity shows a dash, never a "0".
    expect(within(stages as HTMLElement).getByText('—')).toBeInTheDocument();
    expect(within(stages as HTMLElement).getByText('#1')).toBeInTheDocument();
  });

  it('totals the rows in the footer', () => {
    renderWide();

    expect(screen.getByText('2 entities')).toBeInTheDocument();
    expect(screen.getByText('12,354')).toBeInTheDocument();
    // Totals trash count matches the single row that has soft-deleted records.
    const footer = screen.getByText('2 entities').closest('tr');
    expect(footer).not.toBeNull();
    expect(within(footer as HTMLElement).getByText('7')).toBeInTheDocument();
  });

  it('shows dashes in the footer when nothing is soft-deleted', () => {
    renderWide(emptyTrashSummary());

    expect(screen.getByText('1 entities')).toBeInTheDocument();
    // The single entity row and the footer total both print 9.
    expect(screen.getAllByText('9')).toHaveLength(2);
    expect(screen.getAllByText('—')).toHaveLength(2);
  });
});

describe('ContentsTable — phone rows', () => {
  function renderNarrow(data = summary()) {
    stubMedia(false);
    return render(<ContentsTable summary={data} />);
  }

  it('replaces the table with one list row per entity', () => {
    renderNarrow();

    expect(screen.queryByRole('table')).not.toBeInTheDocument();
    expect(screen.queryByRole('columnheader')).not.toBeInTheDocument();
    expect(screen.getAllByRole('listitem')).toHaveLength(2);
  });

  it('keeps the label, counts and restore order in each row', () => {
    renderNarrow();

    expect(screen.getByText('Contacts')).toBeInTheDocument();
    expect(screen.getByText('Pipeline stages')).toBeInTheDocument();
    expect(screen.getByText('12,345')).toBeInTheDocument();
    expect(screen.getByText('restore #4')).toBeInTheDocument();
    expect(screen.getByText('restore #1')).toBeInTheDocument();
  });

  it('spells the trash count out instead of dashing it', () => {
    renderNarrow();

    expect(screen.getByText('7 in trash')).toBeInTheDocument();
    expect(screen.getByText('no trash')).toBeInTheDocument();
  });

  it('says "no trash" for every row when nothing is soft-deleted', () => {
    renderNarrow(emptyTrashSummary());

    expect(screen.getAllByRole('listitem')).toHaveLength(1);
    expect(screen.getByText('no trash')).toBeInTheDocument();
    expect(screen.queryByText(/ in trash$/)).not.toBeInTheDocument();
  });
});

describe('Stat', () => {
  it('prints the eyebrow, the grouped number and the caption', () => {
    render(<Stat label="Records" value={12345} sub="rows written as JSON + CSV" />);

    expect(screen.getByText('Records')).toBeInTheDocument();
    expect(screen.getByText('12,345')).toBeInTheDocument();
    expect(screen.getByText('rows written as JSON + CSV')).toBeInTheDocument();
  });

  it('renders zero as "0", not as a dash or an empty cell', () => {
    render(<Stat label="In trash" value={0} sub="soft-deleted, still included" />);

    expect(screen.getByText('0')).toBeInTheDocument();
    expect(screen.queryByText('—')).not.toBeInTheDocument();
  });
});

describe('Omissions', () => {
  it('lists every excluded table with its reason', () => {
    render(<Omissions summary={summary()} />);

    expect(screen.getByRole('heading', { level: 2, name: 'Never exported' })).toBeInTheDocument();
    expect(screen.getByText('Session')).toBeInTheDocument();
    expect(
      screen.getByText(/A restored instance asks everyone to sign in again/),
    ).toBeInTheDocument();
    expect(screen.getByText('PasswordResetToken')).toBeInTheDocument();
    expect(screen.getByText(/A restored instance issues new ones/)).toBeInTheDocument();
    expect(screen.getAllByRole('listitem')).toHaveLength(2);
  });

  it('warns that the archive carries credentials and is not a backup', () => {
    render(<Omissions summary={summary()} />);

    expect(
      screen.getByRole('heading', { level: 2, name: 'Handle it like the database' }),
    ).toBeInTheDocument();
    expect(screen.getByText(/bcrypt password hashes/)).toBeInTheDocument();
    expect(screen.getByText(/encrypted storage, need-to-know access/)).toBeInTheDocument();
    // A custody artifact, not a backup — pg_dump stays the backup path.
    expect(screen.getByText(/not a backup/)).toBeInTheDocument();
    expect(screen.getByText('pg_dump')).toBeInTheDocument();
  });

  it('renders an empty omission list without inventing entries', () => {
    render(<Omissions summary={summary({ excluded: [] })} />);

    expect(screen.getByRole('heading', { level: 2, name: 'Never exported' })).toBeInTheDocument();
    expect(screen.queryAllByRole('listitem')).toHaveLength(0);
  });
});

describe('VerificationStrip', () => {
  it('shows both checksum commands', () => {
    render(<VerificationStrip summary={summary()} />);

    expect(
      screen.getByRole('heading', { level: 2, name: /Verify the checksums before you trust it/ }),
    ).toBeInTheDocument();
    expect(screen.getByText('SHA256SUMS')).toBeInTheDocument();
    expect(screen.getByText('sha256sum -c SHA256SUMS')).toBeInTheDocument();
    expect(screen.getByText('Get-FileHash SHA256SUMS -Algorithm SHA256')).toBeInTheDocument();
    expect(screen.getByText('PS>')).toBeInTheDocument();
  });

  it('stamps the format version, application version and snapshot time', () => {
    render(<VerificationStrip summary={summary()} />);

    const stamp = screen.getByText(/Format version 1/);
    expect(stamp).toHaveTextContent('Custotal 2.0.0');
    expect(stamp).toHaveTextContent(
      `snapshot taken ${SNAPSHOT_FORMAT.format(new Date(GENERATED_AT))}`,
    );
  });

  it('follows the summary when the application version changes', () => {
    render(<VerificationStrip summary={summary({ custotalVersion: '2.1.0' })} />);

    const stamp = screen.getByText(/Format version 1/);
    expect(stamp).toHaveTextContent('Custotal 2.1.0');
    expect(stamp).not.toHaveTextContent('2.0.0');
  });
});
