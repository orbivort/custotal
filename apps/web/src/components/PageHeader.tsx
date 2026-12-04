import type { ReactNode } from 'react';
import { BrandMark } from './BrandMark';

export function PageHeader({
  title,
  subtitle,
  actions,
  badge,
  brandMark = false,
}: {
  title: string;
  subtitle?: string;
  actions?: ReactNode;
  /**
   * Trailing marker beside the title — the status chip on a contact, the stage
   * chip on a deal. It lives in the title row so a record page has the same
   * anatomy as a list page instead of hand-rolling its own heading block.
   */
  badge?: ReactNode;
  /**
   * Puts the mark beside the heading. Off by default, and it should stay off
   * for anything rendered inside the app shell: the rail already carries the
   * brand on every one of those screens, so a second mark next to the title
   * adds no information and competes with the page's own identity. Turn it on
   * only where the shell is absent — a print or export header, a report cover,
   * an embedded view.
   */
  brandMark?: boolean;
}) {
  return (
    // Stacks below `sm`: a title plus two or three actions cannot share one row
    // on a phone without one of them being clipped, and the actions are the
    // part of the header that stays usable either way.
    <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-start sm:justify-between sm:gap-4">
      <div className="min-w-0">
        {/* The badge wraps with the title rather than pushing it off the row.
            `min-w-0` on the heading is what lets a long record name break inside
            the column: without it the flex item's min-content width wins and the
            whole page scrolls sideways. The break itself comes from the base
            `overflow-wrap: anywhere` on headings in src/index.css — a
            `break-words` utility here would replace it with the weaker
            `break-word` and lose the intrinsic-width fix. */}
        <div className="flex flex-wrap items-center gap-2.5">
          {/* 26px tracks the h1 across its 26px→30px responsive step: it reads
              as a heading ornament at the small end and still belongs at the
              large one, which no single fixed size manages at both. */}
          {/* Size, family, weight and tracking come from the base `h1` rule in
              src/index.css, which is the single definition of the page-title
              step. Restating them here is how the two drifted apart in the
              first place. */}
          {brandMark ? <BrandMark size={26} /> : null}
          <h1 className="min-w-0">{title}</h1>
          {badge}
        </div>
        {subtitle ? <p className="mt-1 text-15 text-ink-muted">{subtitle}</p> : null}
      </div>
      {/* Wraps rather than overflows when a page passes three actions. */}
      {/* `ml-auto` matters only once the actions wrap onto their own line at
          `sm`: the row's own `justify-between` then has a single item and
          would leave the primary action stranded at the left edge. */}
      {actions ? (
        <div className="flex flex-wrap items-center gap-2 sm:ml-auto">{actions}</div>
      ) : null}
    </div>
  );
}
