/**
 * A value-per-category chart with two renderings of the same data:
 *
 * - from `sm` up, the original scaled SVG. Its labels are sized in user units
 *   against a 640-wide viewBox, which is fine while the box is at least ~640px
 *   wide and unreadable below that — at 360px the 11px labels render at about
 *   6px.
 * - below `sm`, a labelled bar list. Same numbers, real text at a real size, and
 *   it reads top-to-bottom instead of forcing a sideways scan of a squeezed
 *   axis.
 *
 * Only one of the two is displayed at a time, so only one is in the
 * accessibility tree; both are in the DOM so a resize does not need a
 * `matchMedia` subscription. The shared minimum height keeps the panel from
 * jumping when a short dataset switches between them.
 */
export function BarChart({
  data,
  formatValue,
  label = 'Bar chart',
}: {
  data: { label: string; value: number }[];
  formatValue: (n: number) => string;
  /** Accessible name. Callers should say what the chart is *of*. */
  label?: string;
}) {
  const width = 640;
  const height = 240;
  const padX = 24;
  const padTop = 28;
  const padBottom = 46;
  const max = Math.max(...data.map((d) => d.value), 1);
  const slot = (width - padX * 2) / Math.max(data.length, 1);
  const barW = Math.min(64, slot * 0.55);

  // Past six categories the axis labels collide. The bars stay (the shape of the
  // data is the point); every other tick keeps the axis legible.
  const thinTicks = data.length > 6;

  return (
    <div className="min-h-40">
      <ul className="space-y-2.5 sm:hidden" aria-label={label}>
        {data.map((d) => (
          <li
            key={d.label}
            // A fixed label column and a flexible track: the bars share one
            // scale, which is the thing a bar chart is for.
            className="grid grid-cols-[minmax(0,6.5rem)_minmax(0,1fr)] items-center gap-3"
          >
            <span className="truncate text-13 text-ink-muted" title={d.label}>
              {d.label}
            </span>
            <span className="flex min-w-0 items-center gap-2">
              <span className="h-2.5 min-w-0 flex-1 overflow-hidden rounded-full bg-fill">
                <span
                  className="block h-full rounded-full bg-forest"
                  style={{ width: `${Math.max((d.value / max) * 100, 2)}%` }}
                />
              </span>
              <span className="shrink-0 text-12 font-medium tabular-nums text-ink">
                {formatValue(d.value)}
              </span>
            </span>
          </li>
        ))}
      </ul>

      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="hidden w-full sm:block"
        role="img"
        aria-label={label}
      >
        <desc>
          {data.length === 0
            ? 'No data.'
            : `${data.length} categories. Largest value ${formatValue(max)}.`}
        </desc>
        {data.map((d, i) => {
          const cx = padX + slot * i + slot / 2;
          const h = (d.value / max) * (height - padTop - padBottom);
          const x = cx - barW / 2;
          const y = height - padBottom - h;
          return (
            <g key={d.label}>
              <rect
                x={x}
                y={y}
                width={barW}
                height={Math.max(h, 2)}
                rx={5}
                fill="var(--color-forest)"
              />
              <text
                x={cx}
                y={y - 8}
                textAnchor="middle"
                fontSize="11.5"
                fill="var(--color-ink-muted)"
                fontWeight={500}
              >
                {formatValue(d.value)}
              </text>
              {thinTicks && i % 2 === 1 ? null : (
                <text
                  x={cx}
                  y={height - padBottom + 18}
                  textAnchor="middle"
                  fontSize="11"
                  fill="var(--color-ink-faint)"
                >
                  {d.label}
                </text>
              )}
            </g>
          );
        })}
      </svg>
    </div>
  );
}
