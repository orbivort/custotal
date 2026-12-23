// Component tests for the custody export page.
//
// The API service and toast are mocked; the real useQuery hook drives the fetch
// exactly as it does in the app. `ContentsTable` picks its element tree from
// `useMediaQuery`, so the stub pins it to the stacked phone layout — the same
// branch AuditPage tests cover.
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CustodyExportSummary } from '@custotal/contracts/domain';
import CustodyExportPage from './CustodyExportPage';

const h = vi.hoisted(() => ({
  getCustodyExportSummary: vi.fn(),
  downloadCustodyArchive: vi.fn(),
  show: vi.fn(),
}));

vi.mock('./adminApi', () => ({
  getCustodyExportSummary: h.getCustodyExportSummary,
  downloadCustodyArchive: h.downloadCustodyArchive,
}));
vi.mock('../../components/toast', () => ({ useToast: () => ({ show: h.show }) }));

const SUMMARY: CustodyExportSummary = {
  formatVersion: 1,
  custotalVersion: '0.1.0',
  generatedAt: '2026-12-05T09:31:07.123Z',
  entities: [
    {
      key: 'stage',
      table: 'Stage',
      label: 'Pipeline stages',
      rows: 6,
      deletedRows: 0,
      restoreOrder: 1,
    },
    {
      key: 'contact',
      table: 'Contact',
      label: 'Contacts',
      rows: 9,
      deletedRows: 1,
      restoreOrder: 4,
    },
  ],
  excluded: [
    {
      table: 'Session',
      reason: 'Live sign-in sessions. A restored instance asks everyone to sign in again.',
    },
  ],
  totals: { entities: 2, rows: 15, deletedRows: 1 },
};

/** The one query `ContentsTable` reads; everything else stays false. */
const WIDE_QUERY = '(min-width: 1024px)';

/**
 * Pin the phone branch deliberately: modern jsdom ships `matchMedia` and reports
 * the default 1024px viewport as wide, which would render the desktop table.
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

function renderPage() {
  return render(
    <MemoryRouter>
      <CustodyExportPage />
    </MemoryRouter>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  stubMedia(false);
  h.getCustodyExportSummary.mockResolvedValue(SUMMARY);
  h.downloadCustodyArchive.mockResolvedValue(undefined);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('CustodyExportPage', () => {
  it('shows the archive name, counts and every entity once the preview settles', async () => {
    renderPage();

    expect(
      await screen.findByRole('heading', { level: 1, name: 'Custody export' }),
    ).toBeInTheDocument();
    expect(
      screen.getByText('custotal-custody-2026-12-05T09-31-07-123Z-v1.zip'),
    ).toBeInTheDocument();
    // "Pipeline stages" also names the AdminNav tab, so pin the row to its
    // per-entity detail line instead of the label.
    expect(screen.getByText('restore #1')).toBeInTheDocument();
    expect(screen.getByText('restore #4')).toBeInTheDocument();
    expect(screen.getByText('Contacts')).toBeInTheDocument();
    // Totals: 2 entities / 15 rows / 1 soft-deleted record.
    expect(screen.getByText('15')).toBeInTheDocument();
    expect(screen.getByText('1 in trash')).toBeInTheDocument();
    expect(screen.getByText('no trash')).toBeInTheDocument();
  });

  it('states what is never exported and that the archive holds credentials', async () => {
    renderPage();

    expect(await screen.findByText('Never exported')).toBeInTheDocument();
    expect(screen.getByText('Session')).toBeInTheDocument();
    expect(screen.getByText(/bcrypt password hashes/)).toBeInTheDocument();
    expect(screen.getByText(/not a backup/)).toBeInTheDocument();
  });

  it('downloads the archive once and confirms it', async () => {
    renderPage();
    const button = await screen.findByRole('button', { name: 'Export archive' });

    fireEvent.click(button);

    await waitFor(() => expect(h.downloadCustodyArchive).toHaveBeenCalledTimes(1));
    await waitFor(() =>
      expect(h.show).toHaveBeenCalledWith('Custody archive exported.', 'success'),
    );
    // The button is disabled while the request is in flight, then returns.
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Export archive' })).toBeEnabled(),
    );
  });

  it('re-counts in place when the administrator asks for fresh numbers', async () => {
    renderPage();
    await screen.findByText('Contacts');
    expect(h.getCustodyExportSummary).toHaveBeenCalledTimes(1);

    // The accessible name flips to "Refreshing…" while the request is in flight,
    // so match the stable prefix rather than the idle label.
    fireEvent.click(screen.getByRole('button', { name: /^Refresh/ }));

    await waitFor(() => expect(h.getCustodyExportSummary).toHaveBeenCalledTimes(2));
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Refresh counts' })).toBeEnabled(),
    );
  });

  it('surfaces a download failure without pretending the file arrived', async () => {
    h.downloadCustodyArchive.mockRejectedValue(new Error('Server unavailable'));
    renderPage();

    fireEvent.click(await screen.findByRole('button', { name: 'Export archive' }));

    await waitFor(() => expect(h.show).toHaveBeenCalledWith('Server unavailable', 'error'));
  });

  it('offers a retry when the preview cannot be loaded', async () => {
    h.getCustodyExportSummary.mockRejectedValue(new Error('Preview unavailable'));
    renderPage();

    expect(await screen.findByText('Preview unavailable')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument();
  });
});
