import { type ReactNode, useId } from 'react';
import { ChevronDownIcon, FilterIcon } from '../icons';

/**
 * Wraps the secondary controls of a filter bar so a phone shows one labelled
 * row instead of five stacked selects, while a desktop keeps the inline row it
 * has always had.
 *
 * The mechanics live in `src/index.css` (`.filters`): the body is hidden below
 * `sm` until the toggle is checked, and flattens into the parent's flex row from
 * `sm` up via `display: contents`. Nothing here depends on JavaScript, so the
 * controls are still in the DOM and still reachable with the keyboard at every
 * width — the toggle only changes what is painted.
 */
export function FiltersDisclosure({
  activeCount,
  children,
  label = 'Filters',
}: {
  /** Number of filters currently narrowing the list; shown on the toggle. */
  activeCount: number;
  /** The filter controls, rendered inline from `sm` up. */
  children: ReactNode;
  label?: string;
}) {
  const id = useId();

  return (
    <div className="filters">
      <input id={id} type="checkbox" className="filters-toggle peer sr-only" />
      {/* Styled as a control, not as a text link: it sits in a row of selects and
          should read as one of them. `sm:hidden` removes it once the controls
          are visible again — a toggle with nothing to toggle is noise. */}
      <label
        htmlFor={id}
        className="filters-label flex w-full cursor-pointer items-center gap-2 rounded-md border hairline bg-cream px-3 py-2 text-13 font-medium text-ink-muted transition-colors touch:min-h-11 hover:text-ink peer-focus-visible:outline-hidden peer-focus-visible:field-ring sm:hidden"
      >
        <FilterIcon className="size-4" />
        {label}
        {activeCount > 0 ? (
          <span className="flex min-w-5 items-center justify-center rounded-full bg-forest/10 px-1.5 text-11 font-semibold text-forest">
            {activeCount}
          </span>
        ) : null}
        <ChevronDownIcon className="filters-chevron ml-auto size-4 transition-transform" />
      </label>
      <div className="filters-body">{children}</div>
    </div>
  );
}
