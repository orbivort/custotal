// The ledger itself. A dense, hairline-ruled table on wide screens and stacked
// event cards on phones. The two trees are branched, never both rendered, so a
// screen reader does not meet every event twice.
//
// The page is a ledger, not a log viewer: one brass spine down the bound edge,
// one band per day, and a monospace time column with tabular figures so the
// timestamps stack into a single vertical rule.
import { Fragment, type ReactNode } from 'react';
import { Link } from 'react-router';
import { ChevronDownIcon } from '../../components/icons';
import { cn } from '../../lib/cn';
import { initials } from '../../lib/format';
import { useMediaQuery } from '../../lib/hooks';
import type { AuditEvent } from '@custotal/contracts/domain';
import { ActionBadge, SnapshotPair, entityHref, entityLabel } from './AuditTrailView';

function pad(n: number): string {
  return String(n).padStart(2, '0');
}

/**
 * Pinned to en-US like the rest of the app (`lib/format.ts`): the interface is
 * English, so the day band must not follow the browser locale into another
 * language mid-table.
 */
const DAY_FORMAT = new Intl.DateTimeFormat('en-US', {
  weekday: 'long',
  month: 'long',
  day: 'numeric',
  year: 'numeric',
});

/**
 * Local wall-clock time for the column, plus a long date for the day band. The
 * full ISO stamp stays in `title`/`datetime` so the exact instant is never lost.
 */
function timeParts(iso: string): { day: string; time: string; longDay: string } {
  const d = new Date(iso);
  return {
    day: `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`,
    time: `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`,
    longDay: DAY_FORMAT.format(d),
  };
}

/**
 * Rows arrive newest first, so a new day always begins a new band. Repeating the
 * date on all twenty-five rows is noise; stamping it once per day is how a
 * ledger is ruled.
 */
function groupByDay(events: AuditEvent[]): { day: string; label: string; events: AuditEvent[] }[] {
  const groups: { day: string; label: string; events: AuditEvent[] }[] = [];
  for (const event of events) {
    const { day, longDay } = timeParts(event.timestamp);
    const last = groups.at(-1);
    if (last?.day === day) last.events.push(event);
    else groups.push({ day, label: longDay, events: [event] });
  }
  return groups;
}

/** Request ids are random v4 uuids: any eight characters identify one request. */
function shortId(id: string | undefined): string {
  return id ? `${id.slice(0, 8)}…` : '—';
}

/**
 * Container and proxy stacks report an IPv4 client as an IPv4-mapped IPv6
 * address. The `::ffff:` prefix is seven identical characters on every row of
 * every self-hosted install, so it is dropped for display; `title` keeps the
 * address exactly as recorded.
 */
function formatIp(ip: string | undefined): string {
  if (!ip) return '—';
  return ip.startsWith('::ffff:') ? ip.slice(7) : ip;
}

/**
 * Record ids are uuidv7, whose leading bits are a timestamp — rows written in the
 * same millisecond share a prefix, so the *tail* is what tells two records apart.
 */
function shortRecordId(id: string | undefined): string {
  return id ? `…${id.slice(-8)}` : '—';
}

function ActorCell({ event }: { event: AuditEvent }) {
  const name = event.actorName ?? 'Unknown actor';
  return (
    <div className="flex min-w-0 items-center gap-2">
      <span
        className="flex size-7 shrink-0 items-center justify-center rounded-full border hairline bg-surface-tint text-11 font-medium text-ink-muted"
        aria-hidden="true"
      >
        {initials(name)}
      </span>
      <div className="min-w-0">
        <p className="truncate text-13 font-medium text-ink">{name}</p>
        <p className="truncate text-12 text-ink-faint">
          {event.actorEmail ?? 'no address recorded'}
        </p>
      </div>
    </div>
  );
}

/**
 * The record type is the headline; the id is supporting material. A forest-coloured
 * uuid out-shouted the noun it belongs to, so the link is quiet until hovered.
 */
function RecordCell({ event }: { event: AuditEvent }) {
  const href = entityHref(event.entity, event.entityId);
  return (
    <div className="min-w-0">
      <p className="text-13 font-medium text-ink">{entityLabel(event.entity)}</p>
      {href ? (
        <Link
          to={href}
          title={event.entityId}
          className="font-mono text-12 text-ink-muted underline-offset-2 transition-colors hover:text-forest hover:underline focus-visible:field-ring focus-visible:outline-hidden"
        >
          {shortRecordId(event.entityId)}
        </Link>
      ) : (
        <span className="font-mono text-12 text-ink-faint" title={event.entityId}>
          {shortRecordId(event.entityId)}
        </span>
      )}
    </div>
  );
}

function ExpandButton({
  expanded,
  label,
  onClick,
}: {
  expanded: boolean;
  label: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-expanded={expanded}
      aria-label={label}
      className="tap-target inline-flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-md text-ink-faint transition-colors hover:bg-fill hover:text-ink focus-visible:field-ring focus-visible:outline-hidden"
    >
      <ChevronDownIcon
        className={cn('size-4 transition-transform duration-150', expanded && 'rotate-180')}
      />
    </button>
  );
}

/** A white card lifted out of the tinted row, so the diff reads as the payload. */
function SnapshotPanel({ event }: { event: AuditEvent }) {
  return (
    <div className="plate p-3.5">
      <SnapshotPair before={event.before} after={event.after} />
    </div>
  );
}

/**
 * The day rule. Sentence case on purpose: the column headers above are the
 * uppercase micro-labels, and a band that also shouted would read as a second
 * header rather than a section of the trail.
 */
function DayBand({
  label,
  count,
  className,
}: {
  label: string;
  count: number;
  className?: string;
}) {
  return (
    <span className={cn('flex flex-wrap items-baseline gap-x-2', className)}>
      <span className="text-12 font-semibold text-ink">{label}</span>
      <span className="font-mono text-11 text-ink-faint">
        {count} {count === 1 ? 'event' : 'events'}
      </span>
    </span>
  );
}

const COLUMNS = ['Time', 'Actor', 'Action', 'Record', 'Request', 'IP'];

export function AuditLedger({
  events,
  expandedId,
  onToggle,
  footer,
}: {
  events: AuditEvent[];
  expandedId: string | null;
  onToggle: (id: string) => void;
  /** Pagination, rendered inside the plate on wide screens and below the cards on phones. */
  footer?: ReactNode;
}) {
  const wide = useMediaQuery('(min-width: 1024px)');
  const groups = groupByDay(events);

  if (!wide) {
    return (
      <div className="space-y-5">
        {groups.map((group) => (
          <section key={group.day} className="space-y-2">
            <DayBand label={group.label} count={group.events.length} className="px-1" />
            <ul className="space-y-3">
              {group.events.map((event) => {
                const { time } = timeParts(event.timestamp);
                const expanded = expandedId === event.id;
                return (
                  <li key={event.id} className="plate overflow-hidden border-l-2 border-l-warn/50">
                    <div className="flex items-start gap-3 p-4">
                      <time
                        dateTime={event.timestamp}
                        title={event.timestamp}
                        className="shrink-0 whitespace-nowrap font-mono text-12 tabular-nums leading-tight text-ink"
                      >
                        {time}
                      </time>
                      <div className="min-w-0 flex-1 space-y-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <ActionBadge action={event.action} />
                          <RecordCell event={event} />
                        </div>
                        <ActorCell event={event} />
                        <p
                          className="break-all font-mono text-12 text-ink-faint"
                          title={event.requestId}
                        >
                          {shortId(event.requestId)} · {formatIp(event.ip)}
                        </p>
                      </div>
                      <ExpandButton
                        expanded={expanded}
                        label={`${expanded ? 'Hide' : 'Show'} snapshot for ${event.action} on ${event.entity}`}
                        onClick={() => onToggle(event.id)}
                      />
                    </div>
                    {expanded ? (
                      <div className="border-t hairline bg-surface-tint/50 p-4">
                        <SnapshotPair before={event.before} after={event.after} />
                      </div>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          </section>
        ))}
        {footer ? <div>{footer}</div> : null}
      </div>
    );
  }

  return (
    <div className="plate overflow-hidden border-l-2 border-l-warn/80">
      <div className="overflow-x-auto">
        <table className="w-full border-collapse text-left">
          <thead>
            <tr className="bg-surface-tint">
              {COLUMNS.map((label) => (
                <th
                  key={label}
                  scope="col"
                  className="eyebrow whitespace-nowrap px-4 py-2.5 font-semibold"
                >
                  {label}
                </th>
              ))}
              <th scope="col" className="w-12 px-2 py-2.5">
                <span className="sr-only">Snapshot</span>
              </th>
            </tr>
          </thead>
          {groups.map((group) => (
            <tbody key={group.day}>
              {/* Cream, not tint: stacked under the tinted header it read as a second
                  header row. As a white rule with a hairline above, it separates the
                  days without competing with the column labels. */}
              <tr className="border-t hairline">
                <th scope="colgroup" colSpan={7} className="px-4 pb-1 pt-2.5 text-left">
                  <DayBand label={group.label} count={group.events.length} />
                </th>
              </tr>
              {group.events.map((event) => {
                const { time } = timeParts(event.timestamp);
                const expanded = expandedId === event.id;
                return (
                  <Fragment key={event.id}>
                    <tr className="group border-t hairline align-top transition-colors hover:bg-surface-tint/70">
                      <td className="whitespace-nowrap px-4 py-2.5 font-mono text-12 tabular-nums">
                        <time
                          dateTime={event.timestamp}
                          title={event.timestamp}
                          className="text-ink"
                        >
                          {time}
                        </time>
                      </td>
                      <td className="max-w-56 px-4 py-2.5">
                        <ActorCell event={event} />
                      </td>
                      <td className="whitespace-nowrap px-4 py-2.5">
                        <ActionBadge action={event.action} />
                      </td>
                      <td className="px-4 py-2.5">
                        <RecordCell event={event} />
                      </td>
                      <td
                        className="whitespace-nowrap px-4 py-2.5 font-mono text-12 text-ink-faint"
                        title={event.requestId}
                      >
                        {shortId(event.requestId)}
                      </td>
                      <td
                        className="whitespace-nowrap px-4 py-2.5 font-mono text-12 text-ink-faint"
                        title={event.ip}
                      >
                        {formatIp(event.ip)}
                      </td>
                      <td className="px-2 py-2.5">
                        <ExpandButton
                          expanded={expanded}
                          label={`${expanded ? 'Hide' : 'Show'} snapshot for ${event.action} on ${event.entity}`}
                          onClick={() => onToggle(event.id)}
                        />
                      </td>
                    </tr>
                    {expanded ? (
                      <tr className="bg-surface-tint/40">
                        <td colSpan={7} className="px-4 pb-4 pt-2">
                          <SnapshotPanel event={event} />
                        </td>
                      </tr>
                    ) : null}
                  </Fragment>
                );
              })}
            </tbody>
          ))}
        </table>
      </div>
      {footer ? <div className="border-t hairline px-4 py-2.5">{footer}</div> : null}
    </div>
  );
}
