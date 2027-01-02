// Routing tests for the application shell in App.tsx.
//
// Every lazy page is replaced by a static probe so the assertions pin the
// route→page mapping without dragging the real feature modules (and their
// data fetching) into the run. SessionContext is mocked the same way
// RequireAuth.test.tsx does it, so the guards' branches can be driven
// directly; the router itself stays real (RouterProvider over window.history).
//
// The router is created once at App module scope, so re-rendering the static
// import would share one router — and its internal location — across tests,
// leaving them order-dependent. Instead each test stages window.location and
// then re-imports App: afterEach's vi.resetModules() forces the dynamic import
// to re-evaluate the module, and the fresh router snapshots the staged
// location at creation. node_modules stay externalized, so React itself is
// never duplicated.
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import type { User } from '@custotal/contracts/domain';

const h = vi.hoisted(() => ({
  session: {
    user: null as User | null,
    loading: false,
    login: vi.fn(),
    logout: vi.fn(),
  },
}));

vi.mock('./features/auth/SessionContext', () => ({
  SessionProvider: ({ children }: { children: ReactNode }) => <>{children}</>,
  useSession: () => h.session,
}));

// One probe per lazy page: the factories resolve instantly, but the dynamic
// import still settles asynchronously, so lookups use findBy*.
vi.mock('./features/auth/LoginPage', () => ({ default: () => <div>page:login</div> }));
vi.mock('./features/auth/SetPasswordPage', () => ({ default: () => <div>page:set-password</div> }));
vi.mock('./features/auth/ChangePasswordPage', () => ({
  default: () => <div>page:change-password</div>,
}));
vi.mock('./features/dashboard/DashboardPage', () => ({ default: () => <div>page:dashboard</div> }));
vi.mock('./features/contacts/ContactsListPage', () => ({
  default: () => <div>page:contacts-list</div>,
}));
vi.mock('./features/contacts/ContactDetailPage', () => ({
  default: () => <div>page:contact-detail</div>,
}));
vi.mock('./features/contacts/ContactFormPage', () => ({
  default: () => <div>page:contact-form</div>,
}));
vi.mock('./features/accounts/AccountsListPage', () => ({
  default: () => <div>page:accounts-list</div>,
}));
vi.mock('./features/accounts/AccountDetailPage', () => ({
  default: () => <div>page:account-detail</div>,
}));
vi.mock('./features/accounts/AccountFormPage', () => ({
  default: () => <div>page:account-form</div>,
}));
vi.mock('./features/pipeline/PipelinePage', () => ({ default: () => <div>page:pipeline</div> }));
vi.mock('./features/pipeline/OpportunityDetailPage', () => ({
  default: () => <div>page:opportunity-detail</div>,
}));
vi.mock('./features/tasks/TasksPage', () => ({ default: () => <div>page:tasks</div> }));
vi.mock('./features/reports/PipelineReportPage', () => ({
  default: () => <div>page:report-pipeline</div>,
}));
vi.mock('./features/reports/WinLossReportPage', () => ({
  default: () => <div>page:report-winloss</div>,
}));
vi.mock('./features/search/SearchPage', () => ({ default: () => <div>page:search</div> }));
vi.mock('./features/admin/AdminIndexPage', () => ({
  default: () => <div>page:admin-index</div>,
}));
vi.mock('./features/admin/AdminUsersPage', () => ({
  default: () => <div>page:admin-users</div>,
}));
vi.mock('./features/admin/AdminStagesPage', () => ({
  default: () => <div>page:admin-stages</div>,
}));
vi.mock('./features/admin/ImportWizardPage', () => ({
  default: () => <div>page:admin-import</div>,
}));
vi.mock('./features/admin/RecoveryPage', () => ({
  default: () => <div>page:admin-recover</div>,
}));
vi.mock('./features/admin/AutomationPage', () => ({
  default: () => <div>page:admin-automation</div>,
}));
vi.mock('./features/admin/AuditPage', () => ({ default: () => <div>page:admin-audit</div> }));
vi.mock('./features/admin/CustodyExportPage', () => ({
  default: () => <div>page:admin-export</div>,
}));

const ADMIN: User = {
  id: 'u1',
  name: 'Ada Lovelace',
  email: 'ada@example.com',
  role: 'admin',
  authMethod: 'local',
};
const REP: User = { ...ADMIN, id: 'u2', role: 'rep' };

function givenSession(user: User | null) {
  h.session.user = user;
}

/**
 * Renders App against `path` with `user`'s session.
 *
 * The location is staged before the re-import because a freshly created
 * createBrowserRouter reads window.location exactly once, at creation.
 */
async function renderAppAt(path: string, user: User | null) {
  window.history.pushState({}, '', path);
  givenSession(user);
  const { default: FreshApp } = await import('./App');
  return render(<FreshApp />);
}

afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe('App routing', () => {
  it('sends an anonymous visitor to the sign-in screen', async () => {
    await renderAppAt('/', null);

    expect(await screen.findByText('page:login')).toBeInTheDocument();
    expect(screen.queryByText('page:dashboard')).not.toBeInTheDocument();
  });

  it('lands an authenticated user on the dashboard', async () => {
    await renderAppAt('/', ADMIN);

    expect(await screen.findByText('page:dashboard')).toBeInTheDocument();
    expect(screen.queryByText('page:login')).not.toBeInTheDocument();
  });

  it('resolves parameterised detail routes by id', async () => {
    await renderAppAt('/contacts/c1', ADMIN);

    expect(await screen.findByText('page:contact-detail')).toBeInTheDocument();
  });

  it('maps the /reports index to the pipeline report', async () => {
    await renderAppAt('/reports', ADMIN);

    expect(await screen.findByText('page:report-pipeline')).toBeInTheDocument();
    expect(screen.queryByText('page:report-winloss')).not.toBeInTheDocument();
  });

  it('falls back to the dashboard for unknown paths', async () => {
    await renderAppAt('/no-such-page', ADMIN);

    expect(await screen.findByText('page:dashboard')).toBeInTheDocument();
  });

  it('serves the password rotation screen to authenticated users', async () => {
    await renderAppAt('/change-password', ADMIN);

    expect(await screen.findByText('page:change-password')).toBeInTheDocument();
  });

  it('serves the one-time set-password screen without a session', async () => {
    await renderAppAt('/reset-password', null);

    expect(await screen.findByText('page:set-password')).toBeInTheDocument();
  });
});

describe('App admin gating', () => {
  it('serves admin pages to admins', async () => {
    await renderAppAt('/admin/audit', ADMIN);

    expect(await screen.findByText('page:admin-audit')).toBeInTheDocument();
  });

  it('bounces non-admins back to the dashboard', async () => {
    await renderAppAt('/admin/users', REP);

    expect(await screen.findByText('page:dashboard')).toBeInTheDocument();
    expect(screen.queryByText('page:admin-users')).not.toBeInTheDocument();
  });

  it('sends anonymous visitors to login instead of the dashboard', async () => {
    await renderAppAt('/admin/users', null);

    expect(await screen.findByText('page:login')).toBeInTheDocument();
    expect(screen.queryByText('page:admin-users')).not.toBeInTheDocument();
  });
});

describe('App router basename', () => {
  // BASE_URL is read once at module scope, so each case stubs it before the
  // re-import. The probe assertions distinguish basename handling from the
  // catch-all: without the prefix '/demo/pipeline' would land on the dashboard
  // route, not the pipeline page.
  it('strips a deployment sub-path from deep links', async () => {
    window.history.pushState({}, '', '/demo/pipeline');
    vi.stubEnv('BASE_URL', '/demo/');
    const { default: SubPathApp } = await import('./App');

    givenSession(ADMIN);
    render(<SubPathApp />);

    expect(await screen.findByText('page:pipeline')).toBeInTheDocument();
    expect(screen.queryByText('page:dashboard')).not.toBeInTheDocument();
  });

  it('keeps the catch-all working under a sub-path deployment', async () => {
    window.history.pushState({}, '', '/demo/no-such-page');
    vi.stubEnv('BASE_URL', '/demo/');
    const { default: SubPathApp } = await import('./App');

    givenSession(ADMIN);
    render(<SubPathApp />);

    expect(await screen.findByText('page:dashboard')).toBeInTheDocument();
    expect(screen.queryByText('page:login')).not.toBeInTheDocument();
  });
});
