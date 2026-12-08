import { Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { Outlet } from 'react-router';
import { cn } from '../lib/cn';
import { useMediaQuery } from '../lib/hooks';
import { env } from '../config/env';
import { InstanceProvider } from '../features/auth/InstanceContext';
import { MetaProvider } from '../features/meta/MetaContext';
import { LoadingBlock } from './ui/Feedback';
import { Sidebar } from './Sidebar';
import { Topbar } from './Topbar';

/** UI preference: whether the sidebar rail is collapsed to icons. */
const SIDEBAR_COLLAPSED_KEY = 'custotal-sidebar-collapsed';

/** Tailwind's `xl` breakpoint, where the rail stops being an overlay. */
const DESKTOP_RAIL = '(min-width: 80rem)';

/**
 * Reads the persisted rail preference on first paint. Storage can be
 * unavailable (private mode, blocked cookies), so a failure falls back to the
 * expanded rail rather than breaking the shell.
 */
function readStoredCollapsed(): boolean {
  try {
    return window.localStorage.getItem(SIDEBAR_COLLAPSED_KEY) === 'true';
  } catch {
    return false;
  }
}

export default function AppLayout() {
  // The rail width is shared chrome: the aside, the header offset and the main
  // padding must all move together, so the state lives here rather than inside
  // Sidebar.
  const [collapsed, setCollapsed] = useState(readStoredCollapsed);
  // Below `xl` the same rail can be opened as a temporary overlay: the drawer on
  // a phone, the label reveal on a tablet. It is not a preference and is never
  // persisted — a tablet must not open onto a 240px plate covering the page it
  // was asked to show, and the labels there are a lookup, not a layout.
  const [navOpen, setNavOpen] = useState(false);
  const isColumn = useMediaQuery(DESKTOP_RAIL);
  // One answer for the whole shell: are the labels on screen? At `xl` that is
  // the persisted preference; below it, the overlay. Everything else — the aside
  // width, the label visibility, the header offset and the toggle's own state —
  // derives from it, so the rail cannot describe itself two ways at once.
  const expanded = isColumn ? !collapsed : navOpen;
  // Where focus goes back to when the overlay closes: the header's menu button
  // on a phone, the rail's own foot from `md` up, where that button is hidden.
  const openedBy = useRef('mobile-nav-trigger');

  const openNav = useCallback(() => {
    openedBy.current = 'mobile-nav-trigger';
    setNavOpen(true);
  }, []);
  const closeNav = useCallback(() => setNavOpen(false), []);

  const toggleRail = useCallback(() => {
    // The same control drives both modes, so it never has to know which one is
    // on screen: a column either reflows (and remembers) or an overlay opens.
    if (isColumn) {
      setCollapsed((v) => !v);
      return;
    }
    openedBy.current = 'rail-toggle';
    setNavOpen((v) => !v);
  }, [isColumn]);

  useEffect(() => {
    try {
      window.localStorage.setItem(SIDEBAR_COLLAPSED_KEY, String(collapsed));
    } catch {
      // Storage unavailable: the preference still applies for this session.
    }
  }, [collapsed]);

  // Crossing into the column drops the overlay: at `xl` the rail's width comes
  // from the preference again, and an overlay left open would keep a hidden
  // scrim and its focus trap around a rail that needs neither.
  useEffect(() => {
    if (!isColumn) return;
    // Deferred: an effect body must not set state synchronously.
    queueMicrotask(() => setNavOpen(false));
  }, [isColumn]);

  // The overlay is a modal surface, so it owns the keyboard while it is open:
  // focus moves into it, Tab cycles inside it, Escape closes it, and closing
  // hands focus back to the control that opened it. Without this the rail would
  // slide over the page while focus stays on content the scrim now covers.
  useEffect(() => {
    if (!navOpen) return;
    const sidebar = document.getElementById('sidebar');
    // `hidden` controls (the desktop-only rail toggle) stay in the DOM but
    // have no client rect, so they are filtered out of the cycle.
    const focusables = () =>
      Array.from(
        sidebar?.querySelectorAll<HTMLElement>('a[href], button:not([disabled])') ?? [],
      ).filter((el) => el.getClientRects().length > 0);

    // Land on the first destination, not on the close button: the rail exists
    // to navigate.
    (sidebar?.querySelector<HTMLElement>('#sidebar-nav a') ?? focusables()[0])?.focus();

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setNavOpen(false);
        return;
      }
      if (e.key !== 'Tab') return;
      const list = focusables();
      const first = list[0];
      const last = list[list.length - 1];
      if (!first || !last) return;
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      document.getElementById(openedBy.current)?.focus();
    };
  }, [navOpen]);

  // The page behind the overlay must not scroll under the finger.
  useEffect(() => {
    if (!navOpen) return;
    const previous = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = previous;
    };
  }, [navOpen]);

  return (
    <MetaProvider>
      <InstanceProvider>
        <div className="min-h-screen bg-paper">
          {/* Keyboard users can jump past the fixed sidebar navigation. */}
          <a
            href="#main-content"
            className="sr-only focus:not-sr-only focus:absolute focus:left-4 focus:top-4 focus:z-50 focus:rounded-lg focus:bg-cream focus:px-4 focus:py-2 focus:text-sm focus:font-medium focus:text-ink focus:shadow-lg"
          >
            Skip to content
          </a>
          <Sidebar
            expanded={expanded}
            onToggle={toggleRail}
            onCloseNav={closeNav}
            // The rail says so while the workspace on screen is the seeded mock
            // dataset (dev opt-in, or the backend-free demo build), not records.
            mockData={env.mocksEnabled}
          />
          {/* Scrim behind the overlay. It is drawn from `md` up as well, where
              the rail can be opened over content it does not push; at `xl` the
              rail is a column, so there is nothing to dim. */}
          {navOpen ? (
            <div
              className="fixed inset-0 z-30 bg-scrim backdrop-blur-scrim animate-fade-in xl:hidden"
              onClick={closeNav}
              aria-hidden="true"
            />
          ) : null}
          <Topbar expanded={expanded} navOpen={navOpen} onOpenNav={openNav} />
          {/* Below `md` the content owns the full viewport width; from `md` the
              offset is the icon rail, and only a desktop column moves it further.
              An overlay below `xl` covers the content instead, so the offset
              there stays at the rail's resting width. It is not transitioned:
              folding the rail would otherwise reflow every row of the page
              behind it for 150ms. */}
          <main
            id="main-content"
            className={cn('pt-16', 'md:pl-16', expanded ? 'xl:pl-60' : 'xl:pl-16')}
          >
            {/* The column is centred in whatever is left after the rail and caps
                at `max-w-page` (see "9b. PAGE MEASURES" in src/index.css).
                The gutter steps up with the viewport as well: 16px is the floor
                a phone needs, not the gap a 1600px column wants between itself
                and the rail. */}
            <div className="mx-auto max-w-page px-4 py-6 sm:px-6 sm:py-8 lg:px-gutter 2xl:px-12">
              {/* Lazily-loaded route pages (see App.tsx) suspend here while
                  their chunk is fetched; the layout shell stays visible. */}
              <Suspense fallback={<LoadingBlock />}>
                <Outlet />
              </Suspense>
            </div>
          </main>
        </div>
      </InstanceProvider>
    </MetaProvider>
  );
}
