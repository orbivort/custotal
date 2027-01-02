// Component tests for Sidebar, the fixed primary navigation.
//
// Collaborators are mocked so the rail logic is tested in isolation:
// - react-router's NavLink  -> left real, so active state follows the path
// - SessionContext.useSession -> decides whether the admin section renders
// - InstanceContext.useInstance -> supplies the version/environment imprint
// - onToggleCollapsed -> asserted for the collapse/expand control
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { InstanceStatus } from '../features/auth/useInstanceStatus';
import type { User } from '@custotal/contracts/domain';
import { Sidebar } from './Sidebar';

const h = vi.hoisted(() => ({ useSession: vi.fn(), useInstance: vi.fn() }));

vi.mock('../features/auth/SessionContext', () => ({ useSession: h.useSession }));
vi.mock('../features/auth/InstanceContext', () => ({ useInstance: h.useInstance }));

const ADMIN: User = {
  id: 'u1',
  name: 'Ada Lovelace',
  email: 'ada@example.com',
  role: 'admin',
  authMethod: 'local',
};
const REP: User = {
  id: 'u2',
  name: 'Ben Smith',
  email: 'ben@example.com',
  role: 'rep',
  authMethod: 'local',
};

const onToggle = vi.fn();

const INSTANCE: InstanceStatus = {
  state: 'ok',
  info: {
    orgName: 'Custotal',
    version: '0.1.0',
    environment: 'production',
    hostname: 'crm.custotal.local',
    allowPasswordReset: true,
    setupRequired: false,
    sso: { enabled: false, displayName: 'SSO' },
  },
};

function renderSidebar(
  user: User | null = REP,
  path = '/',
  {
    expanded = true,
    mockData = false,
    instance = INSTANCE,
  }: { expanded?: boolean; mockData?: boolean; instance?: InstanceStatus } = {},
) {
  h.useSession.mockReturnValue({ user, loading: false });
  h.useInstance.mockReturnValue(instance);
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Sidebar expanded={expanded} onToggle={onToggle} mockData={mockData} />
    </MemoryRouter>,
  );
}

afterEach(cleanup);

describe('Sidebar', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('renders the wordmark', () => {
    renderSidebar();

    expect(screen.getByText('Custotal')).toBeInTheDocument();
  });

  it('sets the tagline under the wordmark and shows it on the expanded rail', () => {
    renderSidebar();

    const tagline = screen.getByText('The chain-of-custody CRM');
    expect(tagline).not.toHaveClass('md:hidden');
  });

  it('folds the tagline away on the icon rail', () => {
    // A caption left visible beside an absent wordmark would read as a stray
    // line, so it folds with the name.
    renderSidebar(REP, '/', { expanded: false });

    const tagline = screen.getByText('The chain-of-custody CRM');
    expect(tagline).toHaveClass('md:hidden');
  });

  it('renders every primary nav item with its target route', () => {
    renderSidebar();

    const nav = screen.getByRole('navigation');
    const links = within(nav).getAllByRole('link');
    expect(links.map((l) => l.textContent)).toEqual([
      'Dashboard',
      'Contacts',
      'Accounts',
      'Pipeline',
      'Tasks',
      'Pipeline by Stage',
      'Win / Loss',
    ]);
    expect(links.map((l) => l.getAttribute('href'))).toEqual([
      '/',
      '/contacts',
      '/accounts',
      '/pipeline',
      '/tasks',
      '/reports/pipeline',
      '/reports/winloss',
    ]);
  });

  it('labels every nav group', () => {
    renderSidebar(ADMIN);

    expect(screen.getByText('Workspace')).toBeInTheDocument();
    expect(screen.getByText('Reports')).toBeInTheDocument();
    expect(screen.getByText('Admin')).toBeInTheDocument();
  });

  it('gives every nav entry an icon so the collapsed rail stays readable', () => {
    // Regression guard: an icon-less entry used to render as an empty 18px hit
    // area once the rail folded, i.e. seven unreachable-looking destinations.
    renderSidebar(ADMIN, '/', { expanded: false });

    const nav = screen.getByRole('navigation');
    for (const link of within(nav).getAllByRole('link')) {
      expect(link.querySelector('svg')).not.toBeNull();
    }
  });

  it('marks Dashboard as current only on the exact root path', () => {
    renderSidebar(REP, '/');

    expect(screen.getByRole('link', { name: 'Dashboard' })).toHaveAttribute('aria-current', 'page');
    expect(screen.getByRole('link', { name: 'Contacts' })).not.toHaveAttribute('aria-current');
  });

  it('marks the matching section as current on a subroute', () => {
    renderSidebar(REP, '/contacts');

    expect(screen.getByRole('link', { name: 'Contacts' })).toHaveAttribute('aria-current', 'page');
    expect(screen.getByRole('link', { name: 'Dashboard' })).not.toHaveAttribute('aria-current');
  });

  it('hides the admin section for non-admin roles', () => {
    renderSidebar(REP);

    expect(screen.queryByText('Admin')).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Users & roles' })).not.toBeInTheDocument();
  });

  it('hides the admin section when there is no session user', () => {
    renderSidebar(null);

    expect(screen.queryByText('Admin')).not.toBeInTheDocument();
  });

  it('renders the admin section and its routes for admins', () => {
    renderSidebar(ADMIN);

    expect(screen.getByText('Admin')).toBeInTheDocument();
    const adminLinks = [
      'Overview',
      'Users & roles',
      'Pipeline stages',
      'CSV import',
      'Recovery',
      'Custody export',
    ].map((name) => screen.getByRole('link', { name }));
    expect(adminLinks.map((l) => l.getAttribute('href'))).toEqual([
      '/admin',
      '/admin/users',
      '/admin/stages',
      '/admin/import',
      '/admin/recover',
      '/admin/export',
    ]);
  });

  it('does not mark Overview as current on an admin subroute', () => {
    renderSidebar(ADMIN, '/admin/users');

    expect(screen.getByRole('link', { name: 'Users & roles' })).toHaveAttribute(
      'aria-current',
      'page',
    );
    expect(screen.getByRole('link', { name: 'Overview' })).not.toHaveAttribute('aria-current');
  });

  it('renders the release version on the rail foot without repeating the brand', () => {
    renderSidebar();

    // The wordmark above already names the product; the imprint is a release
    // stamp, not a second wordmark.
    expect(screen.getByText('v0.1.0')).toHaveAttribute('title', 'Version 0.1.0 · production');
  });

  it("keeps the foot on the rail's typographic edge, at caption size", () => {
    // Regression guard: the imprint used to sit at `px-3`, i.e. 8px outside the
    // 20px edge the header padding, the eyebrows and the nav icon glyphs share,
    // and at the same size as a nav label. The fold control is also asserted to
    // precede it, because a control parked after the imprint is a control that
    // jumps across the rail as the labels fold away.
    renderSidebar();

    const imprint = screen.getByText('v0.1.0');
    const toggle = screen.getByRole('button', { name: 'Collapse sidebar' });
    expect(imprint).toHaveClass('text-11');
    expect(imprint.parentElement).toHaveClass('pl-2.5');
    expect(toggle.compareDocumentPosition(imprint) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('shows the foot from the icon rail up, so a folded rail can always be opened', () => {
    // Regression guard: the foot used to exist only at `xl`, which left the
    // tablet rail drawn icon-only with no control to reveal its labels.
    renderSidebar(REP, '/', { expanded: false });

    expect(screen.getByRole('button', { name: 'Expand sidebar' }).parentElement).toHaveClass(
      'md:flex',
    );
  });

  it('stamps the rail while the workspace is running on mock data', () => {
    renderSidebar(REP, '/', { mockData: true });

    // Status, not a destination: the stamp sits outside the nav landmark.
    expect(screen.getByText('Mock data')).toBeInTheDocument();
    expect(within(screen.getByRole('navigation')).queryByText('Mock data')).not.toBeInTheDocument();
  });

  it('keeps the mock stamp legible once the rail is folded', () => {
    // The label wraps onto two lines rather than dropping to a mark, so a folded
    // rail still says what the strip means instead of leaving a tinted band.
    renderSidebar(REP, '/', { expanded: false, mockData: true });

    const label = screen.getByText('Mock data');
    expect(label).not.toHaveClass('md:sr-only');
    expect(label).toHaveClass('md:text-center');
  });

  it('leaves the rail unstamped when the API is real', () => {
    renderSidebar();

    expect(screen.queryByText('Mock data')).not.toBeInTheDocument();
  });

  it('omits the version imprint while the instance probe is unresolved', () => {
    renderSidebar(REP, '/', { instance: { state: 'loading' } });

    expect(screen.queryByText(/v0\.1\.0/)).not.toBeInTheDocument();
  });

  it('keeps every nav label reachable by name when the rail is collapsed', () => {
    renderSidebar(REP, '/contacts', { expanded: false });

    expect(screen.getByRole('link', { name: 'Contacts' })).toHaveAttribute('aria-current', 'page');
  });

  it('shows only the expand control, with no imprint, when the rail is collapsed', () => {
    renderSidebar(REP, '/', { expanded: false });

    expect(screen.getByRole('button', { name: 'Expand sidebar' })).toBeInTheDocument();
    // The wordmark is now the only place the product name appears.
    expect(screen.getByText('Custotal')).toBeInTheDocument();
    expect(screen.queryByText(/v0\.1\.0/)).not.toBeInTheDocument();
  });

  it('exposes a toggle reporting the expanded state', () => {
    renderSidebar();

    expect(screen.getByRole('button', { name: 'Collapse sidebar' })).toHaveAttribute(
      'aria-expanded',
      'true',
    );
  });

  it('reports the collapsed state and asks the shell to expand', () => {
    renderSidebar(REP, '/', { expanded: false });

    const toggle = screen.getByRole('button', { name: 'Expand sidebar' });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');

    fireEvent.click(toggle);

    expect(onToggle).toHaveBeenCalledTimes(1);
  });
});
