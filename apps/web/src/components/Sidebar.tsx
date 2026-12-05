import { NavLink } from 'react-router';
import { cn } from '../lib/cn';
import { useInstance } from '../features/auth/InstanceContext';
import { useSession } from '../features/auth/SessionContext';
import {
  BarChartIcon,
  BuildingIcon,
  CheckCircleIcon,
  ChevronRightIcon,
  ColumnsIcon,
  DashboardIcon,
  DownloadIcon,
  HistoryIcon,
  LockIcon,
  RestoreIcon,
  ShieldIcon,
  TrendUpIcon,
  UploadIcon,
  UsersIcon,
  XIcon,
} from './icons';
import { BrandLockup } from './BrandMark';

/** Section eyebrow above a nav group. Visually hidden while the rail is collapsed. */
const GROUP_LABEL = 'px-3 pb-1 pt-5 eyebrow';

/**
 * Stands in for a group eyebrow once the rail is icon-only. An `sr-only` label
 * leaves no box behind, so without this a collapsed rail would run every group
 * together into one undifferentiated column of icons. Hidden below `xl`, where
 * the drawer is always drawn expanded and keeps its labels.
 */
function GroupRule({ collapsed }: { collapsed: boolean }) {
  return (
    <div
      aria-hidden
      // On the icon rail the eyebrow above each group is `sr-only`, so this rule
      // is the only thing separating one run of icons from the next. It steps
      // aside again once the rail is wide enough to show the labels.
      className={cn('mx-2 my-3 border-t hairline', 'hidden md:block', !collapsed && 'xl:hidden')}
    />
  );
}

/**
 * The rail is one component in three modes, split purely by breakpoint:
 *
 * - `xl` and up — a fixed column, either the full 240px rail or the 64px
 *   icon-only rail driven by `collapsed`.
 * - `md` to `xl` — the same column, permanently icon-only. A tablet has room
 *   for 64px of navigation but not for labels, and paying a drawer round-trip
 *   for every destination while that space sits unused is what this mode
 *   removes. `collapsed` is a desktop preference and does not reach this band.
 *   `xl` rather than `lg` is deliberate: between 1024 and 1279 a labelled rail
 *   costs 176px, which is exactly a board column on the data-dense screens
 *   (six pipeline stages need 1424px), so the labels only come back once the
 *   viewport can pay for them.
 * - below `md` — an off-canvas drawer opened from the topbar's menu button.
 *   There is never enough width for even the icon rail next to a phone's
 *   content, so the drawer is always drawn expanded.
 */
// Opaque, like the topbar: the rail carries its own ground, so nav labels are
// never read against the page content scrolling behind them. `surface-tint`
// keeps the rail a half-step lighter than the canvas — the weight the old
// translucent plate was reaching for — without borrowing the canvas colour for
// its contrast. The topbar reads the same token, so the two form one frame.
//
// Only `transform`/`visibility` animate: folding the rail also moves the header
// and the main column, and transitioning `width` would reflow every row of the
// page behind it. The width change is instant, which is what a desktop rail
// collapse is expected to feel like.
const ASIDE_BASE =
  'fixed left-0 top-0 z-40 flex h-screen w-72 max-w-[85vw] flex-col border-r hairline bg-surface-tint transition-[transform,visibility] supports-[height:1dvh]:h-dvh md:z-30';

const primaryNav = [
  { to: '/', label: 'Dashboard', icon: DashboardIcon, end: true },
  { to: '/contacts', label: 'Contacts', icon: UsersIcon, end: false },
  { to: '/accounts', label: 'Accounts', icon: BuildingIcon, end: false },
  { to: '/pipeline', label: 'Pipeline', icon: ColumnsIcon, end: false },
  { to: '/tasks', label: 'Tasks', icon: CheckCircleIcon, end: false },
];

const reportNav = [
  { to: '/reports/pipeline', label: 'Pipeline by Stage', icon: BarChartIcon, end: false },
  { to: '/reports/winloss', label: 'Win / Loss', icon: TrendUpIcon, end: false },
];

function Wordmark({ collapsed }: { collapsed: boolean }) {
  // On the icon rail the plated mark alone carries the brand; the wordmark stays
  // in the accessible tree so the shell keeps a labelled home. It returns as
  // soon as the rail is wide enough to hold it — which is `lg`, and only while
  // the desktop preference is expanded. The drawer is never collapsed, so below
  // `md` the label is always visible.
  return (
    <BrandLockup
      size={32}
      tile
      wordmarkClassName={cn('leading-tight', 'md:sr-only', !collapsed && 'xl:not-sr-only')}
    />
  );
}

function NavItem({
  to,
  label,
  icon: Icon,
  end,
  collapsed,
  onNavigate,
}: {
  to: string;
  label: string;
  icon: typeof DashboardIcon;
  end?: boolean;
  collapsed: boolean;
  /** Closes the off-canvas drawer; a no-op while the rail is a column. */
  onNavigate?: () => void;
}) {
  return (
    <NavLink
      to={to}
      end={end}
      onClick={onNavigate}
      // The label stays in the accessible tree (sr-only) while the rail is
      // icon-only, so the destination is still announced and queryable; the
      // title gives the same name back to a pointer on the icon rail.
      title={label}
      className={({ isActive }) =>
        cn(
          // Expanded is the baseline; the icon-only layout is layered on top for
          // `md` (always) and `lg` (when folded), so the drawer keeps its labels
          // at every small width.
          'group relative flex items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium transition-colors cursor-pointer',
          // The current row is marked by a structural cue (a 2px rail marker
          // plus a weight change) as well as by colour, so "you are here" does
          // not depend on distinguishing two navy tints from each other.
          "before:absolute before:inset-y-1.5 before:left-0 before:w-0.5 before:rounded-full before:bg-forest before:transition-opacity before:content-['']",
          'md:justify-center md:gap-0 md:px-0',
          !collapsed && 'xl:justify-start xl:gap-3 xl:px-3',
          collapsed && 'xl:justify-center xl:gap-0 xl:px-0',
          isActive
            ? 'bg-forest/10 font-semibold text-forest before:opacity-100 active:bg-forest/15'
            : 'text-ink-muted before:opacity-0 hover:bg-fill hover:text-ink active:bg-fill-strong',
        )
      }
    >
      <Icon className="size-4.5 shrink-0" />
      <span className={cn('md:sr-only', !collapsed && 'xl:not-sr-only')}>{label}</span>
    </NavLink>
  );
}

// Icons are required rather than optional: an icon-less entry renders as an
// empty hit area in the collapsed rail, which is invisible but still focusable.
// Labels are shared verbatim with the in-page admin tabs (features/admin/AdminNav).
const adminNav = [
  { to: '/admin', label: 'Overview', icon: ShieldIcon, end: true },
  { to: '/admin/users', label: 'Users & roles', icon: LockIcon },
  { to: '/admin/stages', label: 'Pipeline stages', icon: ColumnsIcon },
  { to: '/admin/import', label: 'CSV import', icon: UploadIcon },
  { to: '/admin/recover', label: 'Recovery', icon: RestoreIcon },
  { to: '/admin/audit', label: 'Audit trail', icon: HistoryIcon },
  { to: '/admin/export', label: 'Custody export', icon: DownloadIcon },
];

export function Sidebar({
  collapsed,
  onToggleCollapsed,
  mobileOpen = false,
  onCloseMobile,
}: {
  /** Icon-only rail when true; full 240px rail when false. Applies at `lg` only. */
  collapsed: boolean;
  onToggleCollapsed: () => void;
  /** True while the off-canvas drawer is open below `lg`. */
  mobileOpen?: boolean;
  /** Dismisses the drawer — from the close button, the scrim or a nav tap. */
  onCloseMobile?: () => void;
}) {
  const { user } = useSession();
  const instance = useInstance();
  const isAdmin = user?.role === 'admin';
  // Rendered only once the probe resolves, so the imprint never flashes a
  // placeholder or a stale number.
  const info = instance.state === 'ok' ? instance.info : null;

  return (
    <aside
      id="sidebar"
      className={cn(
        ASIDE_BASE,
        // Off-canvas below `md`. `visibility` rides along with the transform so
        // the closed drawer also leaves the tab order — a translated-but-visible
        // rail would still be focusable, off-screen.
        mobileOpen ? 'visible translate-x-0' : 'invisible -translate-x-full',
        // From `md` up the rail is a permanent column and is always on screen.
        // Its width is fixed at the icon step here; `lg` decides whether it grows
        // back into the labelled rail.
        'md:visible md:translate-x-0 md:w-16',
        collapsed ? 'xl:w-16' : 'xl:w-60',
      )}
    >
      <div
        className={cn(
          'flex h-16 items-center gap-2 border-b hairline px-5',
          // The 32px mark sits centred in the 64px rail.
          'md:justify-center md:px-2',
          collapsed ? 'xl:justify-center xl:px-4' : 'xl:justify-start xl:px-5',
        )}
      >
        <Wordmark collapsed={collapsed} />
        <button
          type="button"
          onClick={onCloseMobile}
          aria-label="Close navigation"
          className="tap-target ml-auto flex size-9 shrink-0 cursor-pointer items-center justify-center rounded-lg text-ink-muted transition-colors hover:bg-fill hover:text-ink active:bg-fill-strong md:hidden"
        >
          <XIcon className="size-5" />
        </button>
      </div>
      <nav id="sidebar-nav" className={cn('flex-1 space-y-1 overflow-y-auto px-3 py-4', 'md:px-2')}>
        <div className={cn(GROUP_LABEL, 'pt-0', 'md:sr-only', !collapsed && 'xl:not-sr-only')}>
          Workspace
        </div>
        {primaryNav.map((item) => (
          <NavItem key={item.to} {...item} collapsed={collapsed} onNavigate={onCloseMobile} />
        ))}
        <GroupRule collapsed={collapsed} />
        <div className={cn(GROUP_LABEL, 'md:sr-only', !collapsed && 'xl:not-sr-only')}>Reports</div>
        {reportNav.map((item) => (
          <NavItem key={item.to} {...item} collapsed={collapsed} onNavigate={onCloseMobile} />
        ))}
        {isAdmin ? (
          <>
            <GroupRule collapsed={collapsed} />
            <div className={cn(GROUP_LABEL, 'md:sr-only', !collapsed && 'xl:not-sr-only')}>
              Admin
            </div>
            {adminNav.map((item) => (
              <NavItem key={item.to} {...item} collapsed={collapsed} onNavigate={onCloseMobile} />
            ))}
          </>
        ) : null}
      </nav>
      {/* One rail foot: the version imprint and the collapse/expand control share
          a single line, with the toggle pinned to the trailing edge. The chevron is
          its own button — folding a visible "Custotal v0.1.0" label into it would
          put the accessible name ("Collapse sidebar") at odds with the visible label
          (WCAG 2.5.3 Label in Name) and would hide the version from assistive tech
          and from text selection. Collapsed, the text drops away and only the expand
          chevron remains. The product name is not repeated here: the wordmark two
          rows above already carries it, and the environment lives in the tooltip.

          Folding the rail is a desktop affordance: on the icon rail there is no
          room for the imprint and nothing to fold, and in the drawer the
          navigation is already the only thing on screen. The line therefore
          exists from `xl` up only. It stays in the DOM at every width — it is
          hidden with CSS, not conditionally rendered, so the version remains
          readable to assistive tech and selectable text on a desktop. */}
      <div
        className={cn(
          'hidden items-center gap-1.5 border-t hairline px-3 py-2 xl:flex',
          collapsed && 'xl:justify-center xl:px-2',
        )}
      >
        {collapsed ? null : (
          <span
            className="min-w-0 flex-1 truncate text-xs text-ink-faint"
            title={info ? `Version ${info.version} · ${info.environment}` : undefined}
          >
            Custotal{info ? ` v${info.version}` : ''}
          </span>
        )}
        <button
          type="button"
          onClick={onToggleCollapsed}
          aria-expanded={!collapsed}
          aria-controls="sidebar-nav"
          aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
          title={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
          className="hidden size-8 shrink-0 cursor-pointer items-center justify-center rounded-lg text-ink-muted transition-colors hover:bg-fill hover:text-ink active:bg-fill-strong xl:flex"
        >
          {/* Points at the edge the rail will move toward: left to collapse,
              right to expand. */}
          <ChevronRightIcon
            className={cn('size-4.5 transition-transform', !collapsed && 'rotate-180')}
          />
        </button>
      </div>
    </aside>
  );
}
