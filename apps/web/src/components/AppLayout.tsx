import { Suspense, useCallback, useEffect, useState } from 'react';
import { Outlet } from 'react-router';
import { cn } from '../lib/cn';
import { InstanceProvider } from '../features/auth/InstanceContext';
import { MetaProvider } from '../features/meta/MetaContext';
import { LoadingBlock } from './ui/Feedback';
import { Sidebar } from './Sidebar';
import { Topbar } from './Topbar';

/** UI preference: whether the sidebar rail is collapsed to icons. */
const SIDEBAR_COLLAPSED_KEY = 'custotal-sidebar-collapsed';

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
  const toggleSidebar = useCallback(() => setCollapsed((v) => !v), []);

  // Below `md` there is no room for a permanent rail, so the same navigation
  // becomes an off-canvas drawer driven by the topbar. From `md` up the rail is
  // a permanent column — icon-only on a tablet, labelled on a desktop — so the
  // two modes are mutually exclusive by breakpoint. That is also why `collapsed`
  // (a desktop-only preference) only ever reaches the rail through `lg:`.
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const openMobileNav = useCallback(() => setMobileNavOpen(true), []);
  const closeMobileNav = useCallback(() => setMobileNavOpen(false), []);

  useEffect(() => {
    try {
      window.localStorage.setItem(SIDEBAR_COLLAPSED_KEY, String(collapsed));
    } catch {
      // Storage unavailable: the preference still applies for this session.
    }
  }, [collapsed]);

  // The drawer is a modal surface, so it owns the keyboard while it is open:
  // focus moves into it, Tab cycles inside it, Escape closes it, and closing
  // hands focus back to the header button that opened it. Without this the rail
  // slides over the page while focus stays on content the scrim now covers.
  useEffect(() => {
    if (!mobileNavOpen) return;
    const sidebar = document.getElementById('sidebar');
    // `hidden` controls (the desktop-only collapse toggle) stay in the DOM but
    // have no client rect, so they are filtered out of the cycle.
    const focusables = () =>
      Array.from(
        sidebar?.querySelectorAll<HTMLElement>('a[href], button:not([disabled])') ?? [],
      ).filter((el) => el.getClientRects().length > 0);

    // Land on the first destination, not on the close button: the drawer exists
    // to navigate.
    (sidebar?.querySelector<HTMLElement>('#sidebar-nav a') ?? focusables()[0])?.focus();

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setMobileNavOpen(false);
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
      document.getElementById('mobile-nav-trigger')?.focus();
    };
  }, [mobileNavOpen]);

  // The page behind the drawer must not scroll under the finger.
  useEffect(() => {
    if (!mobileNavOpen) return;
    const previous = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = previous;
    };
  }, [mobileNavOpen]);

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
            collapsed={collapsed}
            onToggleCollapsed={toggleSidebar}
            mobileOpen={mobileNavOpen}
            onCloseMobile={closeMobileNav}
          />
          {/* Scrim behind the drawer. Rendered only on small viewports, where
              the rail is an overlay rather than a column. */}
          {mobileNavOpen ? (
            <div
              className="fixed inset-0 z-30 bg-scrim backdrop-blur-scrim animate-fade-in md:hidden"
              onClick={closeMobileNav}
              aria-hidden="true"
            />
          ) : null}
          <Topbar
            collapsed={collapsed}
            mobileNavOpen={mobileNavOpen}
            onOpenMobileNav={openMobileNav}
          />
          {/* Below `md` the content owns the full viewport width; the rail
              offset is applied only once the rail is a permanent column, and it
              starts at the icon-rail width there. The offset is not
              transitioned: folding the rail would otherwise reflow every row of
              the page behind it for 150ms. */}
          <main
            id="main-content"
            className={cn('pt-16', 'md:pl-16', collapsed ? 'xl:pl-16' : 'xl:pl-60')}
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
