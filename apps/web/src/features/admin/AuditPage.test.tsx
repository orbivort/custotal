// Component tests for the admin audit trail page.
//
// The API service, meta context and toast are mocked; the real useQuery hook
// drives the fetch exactly as it does in the app. The page renders the mobile
// card branch in jsdom because matchMedia is absent there.
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AuditEvent, AuditTrailPayload, User } from '@custotal/contracts/domain';
import AuditPage from './AuditPage';

const h = vi.hoisted(() => ({
  listAuditEvents: vi.fn(),
  exportAuditTrail: vi.fn(),
  useMeta: vi.fn(),
  show: vi.fn(),
}));

vi.mock('./adminApi', () => ({
  listAuditEvents: h.listAuditEvents,
  exportAuditTrail: h.exportAuditTrail,
}));
vi.mock('../meta/MetaContext', () => ({ useMeta: h.useMeta }));
vi.mock('../../components/toast', () => ({ useToast: () => ({ show: h.show }) }));

const USERS: User[] = [
  { id: 'u1', name: 'Ada Admin', email: 'ada@example.com', role: 'admin', authMethod: 'local' },
  {
    id: 'u2',
    name: 'Dana Manager',
    email: 'dana@example.com',
    role: 'manager',
    authMethod: 'local',
  },
];

function event(overrides: Partial<AuditEvent> = {}): AuditEvent {
  return {
    id: 'audit-1',
    timestamp: '2026-02-10T09:30:00.000Z',
    actorId: 'u2',
    actorName: 'Dana Manager',
    actorEmail: 'dana@example.com',
    action: 'update',
    entity: 'opportunity',
    entityId: 'o-1',
    before: { name: 'Bravo Annual Contract', probability: 50 },
    after: { name: 'Bravo Annual Contract', probability: 60 },
    requestId: 'req-1',
    ip: '203.0.113.18',
    ...overrides,
  };
}

function page(events: AuditEvent[], total = events.length): AuditTrailPayload {
  return { items: events, total, page: 1, pageSize: 25 };
}

function renderPage() {
  return render(
    <MemoryRouter>
      <AuditPage />
    </MemoryRouter>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  h.useMeta.mockReturnValue({ users: USERS });
  h.listAuditEvents.mockResolvedValue(page([event()]));
  h.exportAuditTrail.mockResolvedValue(undefined);
});

afterEach(() => {
  cleanup();
  Reflect.deleteProperty(navigator, 'clipboard');
});

describe('AuditPage', () => {
  it('renders an event with its actor, action and record', async () => {
    renderPage();

    expect(await screen.findByText('Dana Manager')).toBeDefined();
    // Both names also appear as <option> labels in the filter selects.
    expect(screen.getAllByText('update').length).toBeGreaterThan(0);
    expect(screen.getAllByText('Deal').length).toBeGreaterThan(0);
    expect(screen.getByText(/showing everything/)).toBeDefined();
    // One event reads as "1 event", not "1 events".
    expect(document.body.textContent).toContain('1 event ·');
  });

  it('bands the trail under one heading per day', async () => {
    // Midday UTC keeps both stamps on the same local calendar day in every
    // timezone a developer is likely to run the suite in.
    const dayLabel = (iso: string) =>
      new Intl.DateTimeFormat('en-US', {
        weekday: 'long',
        month: 'long',
        day: 'numeric',
        year: 'numeric',
      }).format(new Date(iso));

    const recent = '2026-02-10T12:00:00.000Z';
    const earlier = '2026-02-09T12:00:00.000Z';
    h.listAuditEvents.mockResolvedValue(
      page(
        [
          event({ id: 'a', timestamp: recent }),
          event({ id: 'b', timestamp: recent }),
          event({ id: 'c', timestamp: earlier }),
        ],
        3,
      ),
    );
    renderPage();

    expect(await screen.findByText(dayLabel(recent))).toBeDefined();
    expect(screen.getByText(dayLabel(earlier))).toBeDefined();
    expect(screen.getByText('2 events')).toBeDefined();
    expect(screen.getByText('1 event')).toBeDefined();
    // The date is stamped once per day, not on every row.
    expect(screen.getAllByText(dayLabel(recent))).toHaveLength(1);
  });

  it('applies the filters carried by the URL so a filtered trail can be shared', async () => {
    render(
      <MemoryRouter initialEntries={['/admin/audit?entity=opportunity&action=update']}>
        <AuditPage />
      </MemoryRouter>,
    );

    await screen.findByText('Dana Manager');
    expect(h.listAuditEvents).toHaveBeenCalledWith({
      entity: 'opportunity',
      action: 'update',
      page: 1,
      pageSize: 25,
    });
  });

  it('drops a filter value from the URL that the contract does not know', async () => {
    render(
      <MemoryRouter initialEntries={['/admin/audit?entity=spaceship']}>
        <AuditPage />
      </MemoryRouter>,
    );

    await screen.findByText('Dana Manager');
    expect(h.listAuditEvents).toHaveBeenCalledWith({ page: 1, pageSize: 25 });
  });

  it('reveals the stored before/after pair when a row is expanded', async () => {
    renderPage();

    fireEvent.click(
      await screen.findByRole('button', {
        name: 'Show snapshot for update on opportunity',
      }),
    );

    expect(screen.getByText('Before')).toBeDefined();
    expect(screen.getByText('After')).toBeDefined();
    // The changed value is present on both sides; only the diff marking differs.
    expect(screen.getAllByText('60').length).toBeGreaterThan(0);
  });

  it('applies the actor filter and resets to the first page', async () => {
    renderPage();
    await screen.findByText('Dana Manager');

    fireEvent.change(screen.getByLabelText('Actor'), { target: { value: 'u2' } });
    fireEvent.click(screen.getByRole('button', { name: 'Apply filters' }));

    await waitFor(() =>
      expect(h.listAuditEvents).toHaveBeenLastCalledWith({
        actorId: 'u2',
        page: 1,
        pageSize: 25,
      }),
    );
  });

  it('exports the currently applied filters as a file', async () => {
    renderPage();
    await screen.findByText('Dana Manager');

    fireEvent.change(screen.getByLabelText('Record'), { target: { value: 'opportunity' } });
    fireEvent.click(screen.getByRole('button', { name: 'Apply filters' }));
    await waitFor(() => expect(h.listAuditEvents).toHaveBeenCalledTimes(2));

    fireEvent.click(screen.getByRole('button', { name: /Export CSV/ }));

    await waitFor(() =>
      expect(h.exportAuditTrail).toHaveBeenCalledWith('csv', { entity: 'opportunity' }),
    );
  });

  it('explains an empty trail instead of rendering a broken table', async () => {
    h.listAuditEvents.mockResolvedValue(page([]));
    renderPage();

    expect(await screen.findByText('No changes recorded yet')).toBeDefined();
    expect(screen.queryByRole('list')).toBeNull();
  });

  it('reports an export failure through the toast', async () => {
    h.exportAuditTrail.mockRejectedValue(new Error('Export unavailable'));
    renderPage();
    await screen.findByText('Dana Manager');

    fireEvent.click(screen.getByRole('button', { name: /Export JSON/ }));

    await waitFor(() => expect(h.show).toHaveBeenCalledWith('Export unavailable', 'error'));
  });

  it('links the record through the distinguishing tail of its id', async () => {
    h.listAuditEvents.mockResolvedValue(
      page([event({ entityId: '01a243c7-6efa-7878-b5fe-b7eba55d636d' })]),
    );
    renderPage();

    const link = await screen.findByRole('link', { name: '…a55d636d' });
    expect(link.getAttribute('href')).toBe('/opportunities/01a243c7-6efa-7878-b5fe-b7eba55d636d');
  });

  it('copies the before/after pair as JSON and confirms it', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    renderPage();

    fireEvent.click(
      await screen.findByRole('button', { name: 'Show snapshot for update on opportunity' }),
    );
    fireEvent.click(screen.getByRole('button', { name: /Copy JSON/ }));

    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
    const payload = JSON.parse(writeText.mock.calls[0]![0] as string) as {
      before: Record<string, unknown>;
      after: Record<string, unknown>;
    };
    expect(payload.before.probability).toBe(50);
    expect(payload.after.probability).toBe(60);
    expect(await screen.findByRole('button', { name: /Copied/ })).toBeDefined();
  });

  it('collapses a long snapshot value behind a show-more toggle', async () => {
    const long = 'Fleet telematics rollout across 48 vehicles; '.repeat(4);
    h.listAuditEvents.mockResolvedValue(
      page([event({ before: { notes: long }, after: { notes: `${long} Renewal in 2027.` } })]),
    );
    renderPage();

    fireEvent.click(
      await screen.findByRole('button', { name: 'Show snapshot for update on opportunity' }),
    );

    const toggles = screen.getAllByRole('button', { name: 'Show more' });
    expect(toggles).toHaveLength(2);
    fireEvent.click(toggles[0]!);
    expect(screen.getAllByRole('button', { name: 'Show less' })).toHaveLength(1);
  });
});
