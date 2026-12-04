import type { ReactNode } from 'react';
import { AlertIcon } from '../icons';
import { cn } from '../../lib/cn';

export function Spinner({ className }: { className?: string }) {
  return (
    <span
      className={cn(
        'inline-block size-4 animate-spin rounded-full border-2 border-line-strong border-t-forest',
        className,
      )}
      aria-label="Loading"
    />
  );
}

export function LoadingBlock({ label = 'Loading…' }: { label?: string }) {
  return (
    <div className="flex items-center justify-center gap-2 py-16 text-ink-faint">
      <Spinner />
      <span className="text-sm">{label}</span>
    </div>
  );
}

export function EmptyState({
  title,
  description,
  action,
  secondaryAction,
  icon,
  variant = 'panel',
  tone = 'neutral',
}: {
  title: string;
  description?: string;
  action?: ReactNode;
  /** A quieter second path, rendered beside `action` — never two equal weights. */
  secondaryAction?: ReactNode;
  /** Decorative glyph for the medallion above the title. */
  icon?: ReactNode;
  /**
   * `panel` draws the dashed, tinted slot that marks an unfilled region of a
   * page: it is the same paper as a plate, but the open rule reads as "this
   * slot is not filled yet" rather than as a panel that failed to render.
   * `inline` drops the frame and the generous padding, for a state that is
   * already inside a plate, a dialog or a dashboard panel.
   */
  variant?: 'panel' | 'inline';
  /**
   * `clear` reads as a reassuring all-clear (nothing is wrong, nothing is
   * waiting) instead of an absence (something is missing). It only changes the
   * medallion, so the shape of the state stays identical across the app.
   */
  tone?: 'neutral' | 'clear';
}) {
  return (
    <div
      className={cn(
        'flex flex-col items-center text-center',
        variant === 'panel'
          ? 'rounded-xl border border-dashed border-line-strong bg-surface-tint px-6 py-14'
          : 'px-2 py-10',
      )}
    >
      {icon ? (
        <span
          className={cn(
            'mb-3.5 flex size-11 items-center justify-center rounded-full',
            tone === 'clear' ? 'bg-success/10 text-success' : 'bg-surface-sunken text-ink-muted',
          )}
        >
          {icon}
        </span>
      ) : null}
      {/* A state, not a heading: the page already owns the h1, and a second
          heading level here would put an empty list in the document outline. */}
      <p className="font-display text-19 font-semibold text-ink">{title}</p>
      {description ? <p className="mt-1.5 max-w-sm text-14 text-ink-muted">{description}</p> : null}
      {action || secondaryAction ? (
        <div className="mt-5 flex flex-wrap items-center justify-center gap-2">
          {action}
          {secondaryAction}
        </div>
      ) : null}
    </div>
  );
}

export function ErrorBanner({ message }: { message: string }) {
  return (
    <div className="flex items-center gap-2 rounded-lg border border-danger/20 bg-danger/5 px-4 py-3 text-sm text-danger">
      <AlertIcon className="size-4 shrink-0" />
      <span>{message}</span>
    </div>
  );
}
