import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import { cn } from '../lib/cn';
import { useQuery } from '../lib/hooks';
import { ROLE_LABELS } from '../lib/rbac';
import { initials } from '../lib/format';
import { useSession } from '../features/auth/SessionContext';
import { getTaskSummary } from '../features/tasks/tasksApi';
import type { TaskSummary } from '@custotal/contracts/domain';
import { ChevronDownIcon, InboxIcon, LockIcon, LogOutIcon, MenuIcon, SearchIcon } from './icons';
import { SearchBox } from './SearchBox';

export function Topbar({
  expanded,
  navOpen = false,
  onOpenNav,
}: {
  /** Tracks the sidebar rail width so the header starts at the rail's edge. */
  expanded: boolean;
  /** True while the navigation overlay is open. */
  navOpen?: boolean;
  /** Opens the navigation overlay — the header's menu button, below `md`. */
  onOpenNav?: () => void;
}) {
  const { user, logout } = useSession();
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const menuButtonRef = useRef<HTMLButtonElement>(null);

  const { data: summary } = useQuery<TaskSummary>(getTaskSummary);
  const badge = (summary?.dueToday ?? 0) + (summary?.overdue ?? 0);

  useEffect(() => {
    const onClick = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) setMenuOpen(false);
    };
    document.addEventListener('mousedown', onClick);
    return () => document.removeEventListener('mousedown', onClick);
  }, []);

  // Escape closes the account menu and hands focus back to its trigger, so a
  // keyboard user is never dropped at the top of the document. The button is a
  // disclosure (`aria-expanded`), not a `menu`: it holds two ordinary links,
  // and claiming `aria-haspopup="menu"` without menu roles or arrow-key
  // navigation would promise an interaction model this popup does not have.
  useEffect(() => {
    if (!menuOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      setMenuOpen(false);
      menuButtonRef.current?.focus();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [menuOpen]);

  if (!user) return null;

  return (
    <header
      className={cn(
        // Full-bleed below `md`, where there is no rail to clear; from `md` up
        // the header starts at the rail's edge (icon rail, then either width on
        // a desktop) so both shells move together.
        //
        // The surface is opaque on purpose: a translucent header over a
        // scrolling table lets the rows show through the tab labels and
        // changes the contrast ratio of the chrome with whatever happens to be
        // underneath it. See the design note at the top of index.css.
        //
        // `surface-tint` is the same token the rail uses, so the brand block
        // and the header band read as one continuous frame around the canvas
        // rather than as two surfaces meeting at a hard tonal step.
        'fixed left-0 right-0 top-0 z-20 flex h-16 items-center gap-2 border-b hairline bg-surface-tint px-4 sm:gap-4 sm:px-6 md:left-16',
        expanded ? 'xl:left-60' : 'xl:left-16',
      )}
    >
      <button
        type="button"
        id="mobile-nav-trigger"
        onClick={onOpenNav}
        aria-label="Open navigation"
        aria-expanded={navOpen}
        aria-controls="sidebar"
        className="tap-target -ml-1 flex size-10 shrink-0 cursor-pointer items-center justify-center rounded-lg text-ink-muted transition-colors hover:bg-fill hover:text-ink active:bg-fill-strong md:hidden"
      >
        <MenuIcon className="size-5" />
      </button>

      {/* The combobox needs roughly a full phone's width to be legible, so
          below `sm` it collapses into a link to the dedicated search page. */}
      <div className="hidden min-w-0 flex-1 sm:block">
        <SearchBox />
      </div>
      <Link
        to="/search"
        aria-label="Search"
        className="tap-target flex size-10 shrink-0 items-center justify-center rounded-lg text-ink-muted transition-colors hover:bg-fill hover:text-ink active:bg-fill-strong sm:hidden"
      >
        <SearchIcon className="size-5" />
      </Link>

      <div className="ml-auto flex shrink-0 items-center gap-2">
        <Link
          to="/tasks"
          className="tap-target relative flex items-center justify-center rounded-lg p-2 text-ink-muted transition-colors hover:bg-fill hover:text-ink active:bg-fill-strong"
          aria-label="Open tasks"
        >
          <InboxIcon />
          {badge > 0 ? (
            <span className="absolute -right-0.5 -top-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-danger px-1 text-10 font-semibold text-cream touch:text-11">
              {badge > 99 ? '99+' : badge}
            </span>
          ) : null}
        </Link>

        <div ref={menuRef} className="relative">
          <button
            ref={menuButtonRef}
            type="button"
            onClick={() => setMenuOpen((v) => !v)}
            aria-expanded={menuOpen}
            aria-controls="account-menu"
            className="flex cursor-pointer items-center gap-2.5 rounded-lg py-1 pl-1 pr-2.5 transition-colors hover:bg-fill active:bg-fill-strong"
          >
            <span className="flex size-8 items-center justify-center rounded-full bg-forest text-sm font-semibold text-paper">
              {initials(user.name)}
            </span>
            <span className="hidden text-left sm:block">
              <span className="block text-sm font-medium leading-tight text-ink">{user.name}</span>
              <span className="block text-xs text-ink-faint">{ROLE_LABELS[user.role]}</span>
            </span>
            <ChevronDownIcon
              className={cn('size-4 text-ink-faint transition-transform', menuOpen && 'rotate-180')}
              aria-hidden
            />
          </button>

          {menuOpen ? (
            <div
              id="account-menu"
              className="absolute right-0 top-full z-30 mt-2 w-60 plate p-1.5 shadow-xl animate-scale-in"
            >
              {user.authMethod !== 'sso' ? (
                <Link
                  to="/change-password"
                  onClick={() => setMenuOpen(false)}
                  className="flex w-full items-center gap-2 rounded-md px-3 py-2 text-sm text-ink-muted transition-colors hover:bg-fill active:bg-fill-strong cursor-pointer"
                >
                  <LockIcon className="size-4" aria-hidden />
                  Change password
                </Link>
              ) : null}
              <button
                onClick={logout}
                className="flex w-full items-center gap-2 rounded-md px-3 py-2 text-sm text-danger transition-colors hover:bg-danger/10 active:bg-danger/15 cursor-pointer"
              >
                <LogOutIcon className="size-4" aria-hidden />
                Sign out
              </button>
            </div>
          ) : null}
        </div>
      </div>
    </header>
  );
}
