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
  LinkIcon,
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
 * together into one undifferentiated column of icons. Hidden wherever the labels
 * are on screen — the drawer below `md`, and the rail whenever it is expanded.
 */
function GroupRule({ expanded }: { expanded: boolean }) {
  return (
    <div
      aria-hidden
      // On the icon rail the eyebrow above each group is `sr-only`, so this rule
      // is the only thing separating one run of icons from the next. It steps
      // aside again once the rail is wide enough to show the labels.
      className={cn('mx-2 my-3 border-t hairline', 'hidden md:block', expanded && 'md:hidden')}
    />
  );
}

/**
 * The rail is one component in three modes, split purely by breakpoint, over one
 * state: `expanded`, which means "the labels are on screen".
 *
 * - `xl` and up — a fixed column. Expanded it is the 240px labelled rail;
 *   collapsed it is the 64px icon-only rail, and that choice is a persisted
 *   desktop preference.
 * - `md` to `xl` — a permanent 64px icon rail that can be *opened in place*: the
 *   same aside widens to 240px over the content, under a scrim, and folds back
 *   on a nav tap, Escape, the scrim or its own toggle. A tablet has room for
 *   64px of navigation but not for labels, so here the labels are a temporary
 *   reveal instead of a column the page has to pay for. `xl` rather than `lg` is
 *   deliberate: between 1024 and 1279 a labelled rail costs 176px, which is
 *   exactly a board column on the data-dense screens (six pipeline stages need
 *   1424px), so the labels only become a permanent resident once the viewport
 *   can pay for them. The rail foot exists in this band for the same reason: a
 *   rail that is drawn icon-only with no control to open it reads as broken.
 * - below `md` — the same aside as an off-canvas drawer, opened from the
 *   topbar's menu button. There is never enough width for even the icon rail
 *   next to a phone's content, so the drawer is always drawn expanded.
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
//
// From `md` the rail sits above the scrim (`md:z-40`), because the same element
// is both the overlay and the column: an opened rail has to cover the header and
// content it just grew over.
const ASIDE_BASE =
  'fixed left-0 top-0 z-40 flex h-screen w-72 max-w-[85vw] flex-col border-r hairline bg-surface-tint transition-[transform,visibility] supports-[height:1dvh]:h-dvh md:z-40';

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

function Wordmark({ expanded }: { expanded: boolean }) {
  // On the icon rail the plated mark alone carries the brand. The name stays in
  // the accessible tree as `sr-only`, so the shell keeps a labelled home; the
  // tagline is hidden outright instead, because it is a caption rather than a
  // name — and because `not-sr-only` resets `white-space`, which would let the
  // one-line tagline wrap onto two. Both return whenever the rail is expanded,
  // and in the drawer, which is never drawn collapsed.
  return (
    <BrandLockup
      size={32}
      tile
      tagline="The chain-of-custody CRM"
      wordmarkClassName={cn('leading-tight', !expanded && 'md:sr-only')}
      taglineClassName={cn(!expanded && 'md:hidden')}
    />
  );
}

function NavItem({
  to,
  label,
  icon: Icon,
  end,
  expanded,
  onNavigate,
}: {
  to: string;
  label: string;
  icon: typeof DashboardIcon;
  end?: boolean;
  expanded: boolean;
  /** Folds a temporary rail or the drawer; a no-op in the desktop column. */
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
          // Expanded is the baseline, and it is also what the drawer always
          // draws; the icon-only layout is layered on top from `md` while the
          // rail is folded.
          'group relative flex items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium transition-colors cursor-pointer',
          // The current row is marked by a structural cue (a 2px rail marker
          // plus a weight change) as well as by colour, so "you are here" does
          // not depend on distinguishing two navy tints from each other.
          "before:absolute before:inset-y-1.5 before:left-0 before:w-0.5 before:rounded-full before:bg-forest before:transition-opacity before:content-['']",
          !expanded && 'md:justify-center md:gap-0 md:px-0',
          isActive
            ? 'bg-forest/10 font-semibold text-forest before:opacity-100 active:bg-forest/15'
            : 'text-ink-muted before:opacity-0 hover:bg-fill hover:text-ink active:bg-fill-strong',
        )
      }
    >
      <Icon className="size-4.5 shrink-0" />
      <span className={cn(!expanded && 'md:sr-only')}>{label}</span>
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
  { to: '/admin/automation', label: 'Automation', icon: LinkIcon },
  { to: '/admin/audit', label: 'Audit trail', icon: HistoryIcon },
  { to: '/admin/export', label: 'Custody export', icon: DownloadIcon },
];

export function Sidebar({
  expanded,
  onToggle,
  onCloseNav,
  mockData = false,
}: {
  /** Labels on screen: the labelled rail, or the icon rail's temporary overlay. */
  expanded: boolean;
  /** Opens or folds the rail — the persisted column at `xl`, an overlay below it. */
  onToggle: () => void;
  /** Folds an overlay — from the close button, the scrim or a nav tap. */
  onCloseNav?: () => void;
  /** True while the API is served by the in-browser mock dataset. */
  mockData?: boolean;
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
        // Below `md` the same element is the drawer. `visibility` rides along
        // with the transform so the closed drawer also leaves the tab order — a
        // translated-but-visible rail would still be focusable, off-screen.
        expanded ? 'visible translate-x-0' : 'invisible -translate-x-full',
        // From `md` up the rail is a permanent column and is always on screen.
        // Its width is the one thing the state changes, and it is the same
        // 240px / 64px step in both bands, so one pair of classes serves the
        // desktop column and the temporary expansion alike. Below `xl` that
        // expansion covers the content instead of moving it (the main column
        // keeps its `md:pl-16`), so it is drawn as a plate above the page.
        'md:visible md:translate-x-0',
        expanded ? 'md:w-60 md:shadow-xl xl:shadow-none' : 'md:w-16',
      )}
    >
      <div
        className={cn(
          'flex h-16 items-center gap-2 border-b hairline px-5',
          // The 32px mark sits centred in the 64px icon rail.
          !expanded && 'md:justify-center md:px-2',
        )}
      >
        <Wordmark expanded={expanded} />
        <button
          type="button"
          onClick={onCloseNav}
          aria-label="Close navigation"
          className="tap-target ml-auto flex size-9 shrink-0 cursor-pointer items-center justify-center rounded-lg text-ink-muted transition-colors hover:bg-fill hover:text-ink active:bg-fill-strong md:hidden"
        >
          <XIcon className="size-5" />
        </button>
      </div>
      <nav id="sidebar-nav" className={cn('flex-1 space-y-1 overflow-y-auto px-3 py-4', 'md:px-2')}>
        <div className={cn(GROUP_LABEL, 'pt-0', !expanded && 'md:sr-only')}>Workspace</div>
        {primaryNav.map((item) => (
          <NavItem key={item.to} {...item} expanded={expanded} onNavigate={onCloseNav} />
        ))}
        <GroupRule expanded={expanded} />
        <div className={cn(GROUP_LABEL, !expanded && 'md:sr-only')}>Reports</div>
        {reportNav.map((item) => (
          <NavItem key={item.to} {...item} expanded={expanded} onNavigate={onCloseNav} />
        ))}
        {isAdmin ? (
          <>
            <GroupRule expanded={expanded} />
            <div className={cn(GROUP_LABEL, !expanded && 'md:sr-only')}>Admin</div>
            {adminNav.map((item) => (
              <NavItem key={item.to} {...item} expanded={expanded} onNavigate={onCloseNav} />
            ))}
          </>
        ) : null}
      </nav>
      {/* Mock data is a state of the whole workspace, not a preference, so the
          rail states it as a stamp above the fold control — the place a document
          carries its "draft" mark. A tinted band rather than a pill: a tag in a
          corner is read as metadata, and this is a warning, because every record
          on screen is seeded and the real backend is never contacted. It is
          static like the release stamp below it: a status has no hover, no focus
          and no place in the tab order, and it sits outside the nav landmark so
          it cannot be mistaken for a destination.

          The word carries the meaning and the tint only groups it with the frame:
          colour alone is not a signal. Folded, the label wraps onto two lines
          rather than shortening to a mark — a tinted stripe with a dot in it is
          not a state anyone can read — so the strip grows to two lines of text and
          gives up the seal, which has no room left to do its job.

          It reports the configured mode, not a live probe: if the mock worker
          failed to start, `main.tsx` has already said so in the console, and the
          rail is the wrong place to re-report a boot failure. */}
      {mockData ? (
        <div
          title="Mock data — a seeded demo workspace served by the in-browser mock API. Changes stay in this browser."
          className={cn(
            'flex shrink-0 items-center gap-2 border-t hairline bg-warn/10 pl-2.5 pr-2',
            // Folded, the two-line label centres on the rail's own axis.
            expanded ? 'h-7' : 'h-10 md:justify-center md:pl-2',
          )}
        >
          {expanded ? <span aria-hidden className="size-1.5 shrink-0 bg-warn" /> : null}
          <span
            className={cn(
              'text-11 font-semibold uppercase leading-tight tracking-eyebrow text-warn',
              !expanded && 'md:text-center',
            )}
          >
            Mock data
          </span>
        </div>
      ) : null}
      {/* One rail foot, drawn as the rail's last row: the fold control sits in
          the slot a nav icon occupies, and the version imprint sits in the slot a
          nav label occupies. That is the whole point of the layout — a layout
          control parked at the trailing edge, opposite a column of leading-edge
          icons, has no axis to sit on and jumps ~180px across the rail the moment
          it is used. Anchored to the icon column instead, it holds its position
          to within a couple of pixels between the two widths, and the release
          stamp keeps the rail's one typographic edge.

          The imprint carries only the release number: the wordmark two rows above
          already names the product, so a second "Custotal" in the corner would
          read as a second wordmark. The environment lives in the tooltip.

          The chevron is its own button rather than the row: folding a visible
          version string into it would put the accessible name ("Collapse
          sidebar") at odds with the visible label (WCAG 2.5.3 Label in Name) and
          would hide the version from assistive tech and from text selection. The
          box it draws while the rail is icon-only keeps the lone chevron from
          reading as an eighth destination under the nav. Its direction follows
          the labels: pointing left as they go away, right as they come back.

          The foot exists from `md` up, where a rail can be folded at all — the
          drawer below that is already the only thing on screen, and closing it is
          the header's X. From `md` to `xl` the same control opens the labels as a
          temporary overlay rather than as a column, so the rail is never drawn in
          a folded state it cannot undo. */}
      <div
        className={cn(
          'hidden items-center gap-1 border-t hairline py-1.5 pl-2.5 pr-2 md:flex',
          // Centring once the rail is icon-only: the button centres on the rail's
          // own axis, exactly where the nav icons sit at that width.
          !expanded && 'md:justify-center md:pl-2 md:pr-2',
        )}
      >
        <button
          type="button"
          id="rail-toggle"
          onClick={onToggle}
          aria-expanded={expanded}
          aria-controls="sidebar-nav"
          aria-label={expanded ? 'Collapse sidebar' : 'Expand sidebar'}
          title={expanded ? 'Collapse sidebar' : 'Expand sidebar'}
          className={cn(
            'flex size-9 shrink-0 cursor-pointer items-center justify-center rounded-lg text-ink-muted transition-colors hover:bg-fill hover:text-ink active:bg-fill-strong',
            // The box marks it as chrome in the one state where a bare glyph in
            // the icon column would be mistaken for another destination.
            !expanded && 'md:border hairline',
          )}
        >
          {/* Points the way the labels travel: left as the rail folds, right as
              it opens back up. */}
          <ChevronRightIcon
            className={cn('size-4.5 transition-transform', expanded && 'rotate-180')}
          />
        </button>
        {expanded ? (
          <span
            className="min-w-0 flex-1 truncate text-11 text-ink-faint"
            title={info ? `Version ${info.version} · ${info.environment}` : undefined}
          >
            {info ? `v${info.version}` : null}
          </span>
        ) : null}
      </div>
    </aside>
  );
}
