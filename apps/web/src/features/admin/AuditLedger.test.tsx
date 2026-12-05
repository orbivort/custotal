// Component tests for the audit ledger.
//
// The ledger picks its element tree from `useMediaQuery`, so every case stubs
// `matchMedia` to mount one branch deliberately. jsdom ships no `matchMedia`,
// which would otherwise pin the whole suite to the phone cards. The snapshot
// panel is exercised through the real `AuditTrailView` implementation, since the
// ledger's contract is "expanded rows show the stored pair", not how it renders.
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AuditEvent } from '@custotal/contracts/domain';
import { AuditLedger } from './AuditLedger';

/** The one query the ledger reads; everything else stays false. */
const WIDE_QUERY = '(min-width: 1024px)';

/**
 * jsdom has no `matchMedia`, so the branch is chosen by the stub: `true` mounts
 * the desktop table, `false` the stacked phone cards.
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

const pad = (n: number): string => String(n).padStart(2, '0');

/** Local wall-clock time, exactly as the ledger's time column prints it. */
function clock(iso: string): string {
  const d = new Date(iso);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

/** Same formatter as the day band, so the assertion does not hardcode a locale. */
const DAY_FORMAT = new Intl.DateTimeFormat('en-US', {
  weekday: 'long',
  month: 'long',
  day: 'numeric',
  year: 'numeric',
});

function dayLabel(iso: string): string {
  return DAY_FORMAT.format(new Date(iso));
}

const RECENT = '2026-02-10T12:00:00.000Z';
const EARLIER = '2026-02-09T12:00:00.000Z';

function event(overrides: Partial<AuditEvent> = {}): AuditEvent {
  return {
    id: 'audit-1',
    timestamp: RECENT,
    actorId: 'u2',
    actorName: 'Dana Manager',
    actorEmail: 'dana@example.com',
    action: 'update',
    entity: 'opportunity',
    entityId: '01a243c7-6efa-7878-b5fe-b7eba55d636d',
    before: { name: 'Bravo Annual Contract', probability: 50 },
    after: { name: 'Bravo Annual Contract', probability: 60 },
    requestId: '9f2c1e4a-7b3d-4c5e-8f6a-1b2c3d4e5f60',
    ip: '203.0.113.18',
    ...overrides,
  };
}

function renderLedger({
  events = [event()],
  expandedId = null,
  onToggle = vi.fn(),
  footer,
}: {
  events?: AuditEvent[];
  expandedId?: string | null;
  onToggle?: (id: string) => void;
  footer?: ReactNode;
} = {}) {
  const result = render(
    <MemoryRouter>
      <AuditLedger events={events} expandedId={expandedId} onToggle={onToggle} footer={footer} />
    </MemoryRouter>,
  );
  return { ...result, onToggle };
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('AuditLedger — wide table', () => {
  function renderWide(props: Parameters<typeof renderLedger>[0] = {}) {
    stubMedia(true);
    return renderLedger(props);
  }

  it('renders the ledger columns and one row per event', () => {
    renderWide();

    for (const label of ['Time', 'Actor', 'Action', 'Record', 'Request', 'IP']) {
      expect(screen.getByRole('columnheader', { name: label })).toBeDefined();
    }
    expect(screen.getByRole('table')).toBeDefined();

    expect(screen.getByText('Dana Manager')).toBeDefined();
    expect(screen.getByText('dana@example.com')).toBeDefined();
    expect(screen.getByText('update')).toBeDefined();
    expect(screen.getByText('Deal')).toBeDefined();
    expect(screen.getByText(clock(RECENT))).toBeDefined();
    expect(screen.getByText('9f2c1e4a…')).toBeDefined();
    expect(screen.getByText('203.0.113.18')).toBeDefined();
    // Initials live in a decorative avatar, not in the accessible name.
    expect(screen.getByText('DM')).toBeDefined();
  });

  it('bands events under one heading per local day', () => {
    renderWide({
      events: [
        event({ id: 'a', timestamp: RECENT }),
        event({ id: 'b', timestamp: RECENT }),
        event({ id: 'c', timestamp: EARLIER }),
      ],
    });

    // The date is stamped once per day, not on every row.
    expect(screen.getAllByText(dayLabel(RECENT))).toHaveLength(1);
    expect(screen.getAllByText(dayLabel(EARLIER))).toHaveLength(1);
    expect(screen.getByText('2 events')).toBeDefined();
    expect(screen.getByText('1 event')).toBeDefined();
    // One header row group plus one body per day.
    expect(screen.getAllByRole('rowgroup')).toHaveLength(3);
  });

  it('keeps the snapshot collapsed until the event is the expanded one', () => {
    renderWide();

    expect(screen.queryByText('Record snapshot')).toBeNull();
    expect(screen.queryByText('Before')).toBeNull();
    expect(
      screen.getByRole('button', { name: 'Show snapshot for update on opportunity' }),
    ).toBeDefined();
  });

  it('reveals the stored before/after pair for the expanded event', () => {
    renderWide({ expandedId: 'audit-1' });

    expect(screen.getByText('Record snapshot')).toBeDefined();
    expect(screen.getByText('Before')).toBeDefined();
    expect(screen.getByText('After')).toBeDefined();
    // The changed value is on both sides; only the diff marking differs.
    expect(screen.getAllByText('60').length).toBeGreaterThan(0);
    expect(
      screen.getByRole('button', { name: 'Hide snapshot for update on opportunity' }),
    ).toBeDefined();
  });

  it('asks the parent to toggle the row instead of owning the state', () => {
    const { onToggle } = renderWide({ expandedId: 'audit-1' });

    fireEvent.click(
      screen.getByRole('button', { name: 'Hide snapshot for update on opportunity' }),
    );

    expect(onToggle).toHaveBeenCalledTimes(1);
    expect(onToggle).toHaveBeenCalledWith('audit-1');
  });

  it('drops the IPv4-mapped prefix but keeps the raw address in the title', () => {
    renderWide({ events: [event({ ip: '::ffff:198.51.100.7' })] });

    const cell = screen.getByTitle('::ffff:198.51.100.7');
    expect(cell.textContent).toBe('198.51.100.7');
  });

  it('marks a request and an address the event did not record', () => {
    renderWide({ events: [event({ requestId: undefined, ip: undefined })] });

    expect(screen.getAllByText('—')).toHaveLength(2);
  });

  it('links a record through the distinguishing tail of its uuid', () => {
    renderWide();

    const link = screen.getByRole('link', { name: '…a55d636d' });
    expect(link.getAttribute('href')).toBe('/opportunities/01a243c7-6efa-7878-b5fe-b7eba55d636d');
  });

  it('renders an entity without a detail page as plain text', () => {
    renderWide({
      events: [event({ entity: 'user', entityId: '01a243c7-6efa-7878-b5fe-b7eba55d636d' })],
    });

    expect(screen.queryByRole('link')).toBeNull();
    expect(screen.getByText('User')).toBeDefined();
    const tail = screen.getByText('…a55d636d');
    expect(tail.getAttribute('title')).toBe('01a243c7-6efa-7878-b5fe-b7eba55d636d');
  });

  it('marks a record the event did not identify', () => {
    renderWide({ events: [event({ entityId: undefined })] });

    // A system or sign-in event carries no record id, so there is nothing to link.
    expect(screen.queryByRole('link')).toBeNull();
    expect(screen.getAllByText('—')).toHaveLength(1);
  });

  it('renders the footer inside the plate', () => {
    renderWide({ footer: <span>Page 1 of 2</span> });

    expect(screen.getByText('Page 1 of 2')).toBeDefined();
  });

  it('renders the header alone for an empty trail', () => {
    renderWide({ events: [] });

    // The column header row is the only row; no event body was emitted.
    expect(screen.getAllByRole('row')).toHaveLength(1);
    expect(screen.queryByRole('link')).toBeNull();
  });
});

describe('AuditLedger — phone cards', () => {
  function renderCards(props: Parameters<typeof renderLedger>[0] = {}) {
    stubMedia(false);
    return renderLedger(props);
  }

  it('renders stacked cards instead of a table', () => {
    renderCards();

    expect(screen.queryByRole('table')).toBeNull();
    expect(screen.getAllByRole('list')).toHaveLength(1);
    expect(screen.getAllByRole('listitem')).toHaveLength(1);

    expect(screen.getByText(clock(RECENT))).toBeDefined();
    expect(screen.getByText('Dana Manager')).toBeDefined();
    expect(screen.getByText('update')).toBeDefined();
    expect(screen.getByText('Deal')).toBeDefined();
    // Request and address share one line on a card.
    expect(document.body.textContent).toContain('9f2c1e4a… · 203.0.113.18');
    // The ISO instant stays available as a tooltip even though the column is short.
    expect(screen.getByText(clock(RECENT)).getAttribute('datetime')).toBe(RECENT);
  });

  it('opens a card band per day', () => {
    renderCards({
      events: [event({ id: 'a', timestamp: RECENT }), event({ id: 'b', timestamp: EARLIER })],
    });

    expect(screen.getAllByRole('list')).toHaveLength(2);
    expect(screen.getAllByRole('listitem')).toHaveLength(2);
    expect(screen.getAllByText(dayLabel(RECENT))).toHaveLength(1);
    expect(screen.getAllByText(dayLabel(EARLIER))).toHaveLength(1);
    // Each band holds exactly one event, so both read "1 event".
    expect(screen.getAllByText('1 event')).toHaveLength(2);
  });

  it('falls back when the actor snapshot is missing', () => {
    renderCards({ events: [event({ actorName: undefined, actorEmail: undefined })] });

    expect(screen.getByText('Unknown actor')).toBeDefined();
    expect(screen.getByText('no address recorded')).toBeDefined();
    expect(screen.getByText('UA')).toBeDefined();
  });

  it('renders the snapshot inline for the expanded card', () => {
    renderCards({ expandedId: 'audit-1' });

    expect(screen.getByText('Before')).toBeDefined();
    expect(screen.getByText('After')).toBeDefined();
    expect(
      screen.getByRole('button', { name: 'Hide snapshot for update on opportunity' }),
    ).toBeDefined();
  });

  it('reports the toggle from a card and keeps the footer below the list', () => {
    const { onToggle } = renderCards({ footer: <span>Page 1 of 2</span> });

    fireEvent.click(
      screen.getByRole('button', { name: 'Show snapshot for update on opportunity' }),
    );

    expect(onToggle).toHaveBeenCalledWith('audit-1');
    expect(screen.getByText('Page 1 of 2')).toBeDefined();
  });

  it('renders no cards for an empty trail', () => {
    renderCards({ events: [] });

    expect(screen.queryByRole('list')).toBeNull();
    expect(screen.queryByRole('listitem')).toBeNull();
  });
});
