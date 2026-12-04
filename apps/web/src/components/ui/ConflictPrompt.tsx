import { useEffect, useRef } from 'react';
import { AlertIcon } from '../icons';
import { Button } from './Button';

/**
 * Inline prompt for a stale-write `409 conflict` (FR-CC-13). The user's draft is
 * still in the form when this renders; neither action runs on its own.
 */
export function ConflictPrompt({
  message,
  busy = false,
  onLoadLatest,
  onReapply,
}: {
  message: string;
  /** True while a save is in flight; both actions are disabled. */
  busy?: boolean;
  /** Replace the form with the stored version. */
  onLoadLatest: () => void;
  /** Resubmit the current form values against the stored version. */
  onReapply: () => void;
}) {
  const panelRef = useRef<HTMLDivElement>(null);

  // The prompt renders above the form, but the Save button that just failed is below
  // it, so the user may never see the message. Centre it (the fixed 64px header would
  // cover a top-aligned scroll) and take focus so assistive tech announces it.
  // `scrollIntoView` is feature-guarded because jsdom does not implement it.
  useEffect(() => {
    const panel = panelRef.current;
    if (!panel) return;
    panel.scrollIntoView?.({ block: 'center' });
    panel.focus({ preventScroll: true });
  }, []);

  return (
    <div
      ref={panelRef}
      tabIndex={-1}
      role="alert"
      aria-live="assertive"
      className="rounded-lg border border-warn/40 bg-warn/10 px-4 py-3 text-sm"
    >
      <div className="flex items-start gap-2">
        <AlertIcon className="mt-0.5 size-4 shrink-0 text-warn" />
        <div className="space-y-2">
          <p className="font-medium text-ink">{message}</p>
          <p className="text-ink-muted">
            Your changes are still here. Load the saved version, or save your version on top of it.
          </p>
          <div className="flex flex-wrap gap-2 pt-1">
            <Button
              type="button"
              variant="secondary"
              size="sm"
              disabled={busy}
              onClick={onLoadLatest}
            >
              Load latest
            </Button>
            <Button type="button" variant="primary" size="sm" disabled={busy} onClick={onReapply}>
              Re-apply my changes
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}
