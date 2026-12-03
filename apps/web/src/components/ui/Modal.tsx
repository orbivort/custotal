import { useEffect, useId, useRef, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { XIcon } from '../icons';
import { cn } from '../../lib/cn';

export function Modal({
  open,
  onClose,
  title,
  children,
  footer,
  wide,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  children: ReactNode;
  footer?: ReactNode;
  wide?: boolean;
}) {
  const titleId = useId();
  const panelRef = useRef<HTMLDivElement>(null);

  // Move focus into the dialog on open and restore it to the trigger on close.
  useEffect(() => {
    if (!open) return;
    const previouslyFocused = document.activeElement as HTMLElement | null;
    panelRef.current?.focus();
    return () => previouslyFocused?.focus();
  }, [open]);

  // Escape to close and a minimal focus trap so Tab cannot leave the dialog.
  useEffect(() => {
    if (!open) return;
    const handler = (e: globalThis.KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
        return;
      }
      if (e.key !== 'Tab' || !panelRef.current) return;
      const focusables = panelRef.current.querySelectorAll<HTMLElement>(
        'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
      );
      if (focusables.length === 0) return;
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      const active = document.activeElement;
      if (e.shiftKey && (active === first || !panelRef.current.contains(active))) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && active === last) {
        e.preventDefault();
        first.focus();
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [open, onClose]);

  // Lock background scrolling while the dialog is open.
  useEffect(() => {
    if (!open) return;
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prev;
    };
  }, [open]);

  if (!open) return null;

  // Portal to <body> so the dialog escapes any ancestor stacking context
  // (e.g. pages animated with transform-based fade-up would otherwise trap
  // this fixed element and let the fixed Topbar/Sidebar paint over it).
  return createPortal(
    // Phones get a sheet, not a floating card: on a 360×640 screen in landscape
    // a centred dialog capped at 90dvh leaves the body about two rows tall,
    // which is where forms become unusable. From `sm` up the same panel is the
    // centred dialog it always was.
    <div className="fixed inset-0 z-40 flex items-stretch justify-center sm:items-center sm:p-4">
      <div
        className="absolute inset-0 bg-scrim backdrop-blur-scrim animate-fade-in"
        onClick={onClose}
      />
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        className={cn(
          // Sheet below `sm`: full height, edge to edge, square. From `sm` up
          // the plate returns, and the height is capped against the *dynamic*
          // viewport where it is supported, so a mobile browser's collapsing
          // toolbar cannot push the footer off-screen mid-interaction.
          'relative z-10 flex w-full flex-col plate shadow-2xl outline-hidden animate-scale-in',
          'h-full max-h-none rounded-none border-0',
          'sm:h-auto sm:max-h-[90vh] sm:rounded-2xl sm:border sm:supports-[height:1dvh]:max-h-[90dvh]',
          wide ? 'sm:max-w-2xl' : 'sm:max-w-lg',
        )}
      >
        <div className="flex items-center justify-between gap-3 border-b hairline px-panel py-4">
          <h3 id={titleId} className="min-w-0 font-display text-lg text-ink">
            {title}
          </h3>
          <button
            onClick={onClose}
            className="tap-target -mr-1 flex size-9 shrink-0 cursor-pointer items-center justify-center rounded-md text-ink-faint hover:bg-fill hover:text-ink"
            aria-label="Close"
          >
            <XIcon />
          </button>
        </div>
        <div className="min-h-0 flex-1 overflow-auto overscroll-contain px-panel py-4">
          {children}
        </div>
        {footer ? (
          <div className="flex flex-wrap items-center justify-end gap-2 border-t hairline px-panel pt-4 pb-safe sm:pb-4">
            {footer}
          </div>
        ) : null}
      </div>
    </div>,
    document.body,
  );
}
