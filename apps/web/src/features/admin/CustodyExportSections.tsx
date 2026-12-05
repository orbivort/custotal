// Presentational blocks of the custody export page: the contents table, the two
// omission panels and the verification strip. Kept apart from the page so each
// file stays readable and the data-fetching container stays small.
import type { CustodyExportSummary } from '@custotal/contracts/domain';
import { FileIcon, LockIcon, ShieldIcon } from '../../components/icons';
import { cn } from '../../lib/cn';
import { useMediaQuery } from '../../lib/hooks';

const NUMBER = new Intl.NumberFormat('en-US');
const SNAPSHOT_FORMAT = new Intl.DateTimeFormat('en-US', {
  dateStyle: 'medium',
  timeStyle: 'medium',
});

function Count({ value }: { value: number }) {
  return (
    <span className="font-display text-22 font-semibold leading-none tabular-nums text-ink">
      {NUMBER.format(value)}
    </span>
  );
}

// Phones get three stacked rows (label left, number right) instead of three
// skinny columns whose captions wrap to four lines; from `sm` up it is the
// editorial label / number / caption block.
export function Stat({ label, value, sub }: { label: string; value: number; sub: string }) {
  return (
    <div className="flex items-baseline justify-between gap-3 border-b hairline pb-2.5 last:border-b-0 last:pb-0 sm:block sm:border-0 sm:pb-0">
      <div className="min-w-0">
        <p className="eyebrow">{label}</p>
        <p className="mt-1 text-12 leading-snug text-ink-faint">{sub}</p>
      </div>
      <p className="shrink-0 sm:mt-1.5">
        <Count value={value} />
      </p>
    </div>
  );
}

export function ContentsTable({ summary }: { summary: CustodyExportSummary }) {
  const wide = useMediaQuery('(min-width: 1024px)');

  if (!wide) {
    return (
      <ul className="divide-y divide-border">
        {summary.entities.map((entity) => (
          <li key={entity.key} className="flex items-start justify-between gap-4 px-4 py-3">
            <div className="min-w-0">
              <p className="text-14 font-medium text-ink">{entity.label}</p>
              <p className="mt-0.5 font-mono text-11 text-ink-faint">
                restore #{entity.restoreOrder}
              </p>
            </div>
            <div className="shrink-0 text-right">
              <p className="font-mono text-13 tabular-nums text-ink">
                {NUMBER.format(entity.rows)}
              </p>
              <p className="text-11 text-ink-faint">
                {entity.deletedRows > 0 ? `${entity.deletedRows} in trash` : 'no trash'}
              </p>
            </div>
          </li>
        ))}
      </ul>
    );
  }

  return (
    <div className="overflow-x-auto">
      <table className="w-full border-collapse text-left">
        <caption className="sr-only">
          Archive contents by entity, with row counts, trashed rows and restore order.
        </caption>
        <thead>
          <tr className="border-b hairline bg-surface-tint">
            <th scope="col" className="eyebrow px-4 py-2.5 font-semibold">
              Entity
            </th>
            <th scope="col" className="eyebrow px-4 py-2.5 text-right font-semibold">
              Rows
            </th>
            <th scope="col" className="eyebrow px-4 py-2.5 text-right font-semibold">
              In trash
            </th>
            <th scope="col" className="eyebrow px-4 py-2.5 text-right font-semibold">
              Restore
            </th>
          </tr>
        </thead>
        <tbody className="divide-y divide-border">
          {summary.entities.map((entity) => (
            <tr key={entity.key} className="transition-colors hover:bg-surface-tint/70">
              <td className="px-4 py-2.5">
                <p className="text-13 font-medium text-ink">{entity.label}</p>
                <p className="font-mono text-11 text-ink-faint">{entity.key}</p>
              </td>
              <td className="px-4 py-2.5 text-right font-mono text-13 tabular-nums text-ink">
                {NUMBER.format(entity.rows)}
              </td>
              <td
                className={cn(
                  'px-4 py-2.5 text-right font-mono text-13 tabular-nums',
                  entity.deletedRows > 0 ? 'text-warn' : 'text-ink-faint',
                )}
              >
                {entity.deletedRows > 0 ? NUMBER.format(entity.deletedRows) : '—'}
              </td>
              <td className="px-4 py-2.5 text-right font-mono text-12 tabular-nums text-ink-faint">
                #{entity.restoreOrder}
              </td>
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr className="border-t hairline bg-surface-tint/60">
            <th scope="row" className="px-4 py-2.5 text-left text-12 font-semibold text-ink">
              {summary.totals.entities} entities
            </th>
            <td className="px-4 py-2.5 text-right font-mono text-13 font-semibold tabular-nums text-ink">
              {NUMBER.format(summary.totals.rows)}
            </td>
            <td className="px-4 py-2.5 text-right font-mono text-13 tabular-nums text-warn">
              {summary.totals.deletedRows > 0 ? NUMBER.format(summary.totals.deletedRows) : '—'}
            </td>
            <td className="px-4 py-2.5" />
          </tr>
        </tfoot>
      </table>
    </div>
  );
}

export function Omissions({ summary }: { summary: CustodyExportSummary }) {
  return (
    <div className="grid gap-4 md:grid-cols-2">
      <section className="plate p-5">
        <div className="flex items-center gap-2">
          <LockIcon className="size-4 text-ink-muted" />
          <h2 className="text-15 font-semibold text-ink">Never exported</h2>
        </div>
        <ul className="mt-3 space-y-3">
          {summary.excluded.map((entry) => (
            <li key={entry.table} className="border-l-2 border-l-brass-light pl-3">
              <p className="font-mono text-12 font-medium text-ink">{entry.table}</p>
              <p className="mt-0.5 text-12 leading-relaxed text-ink-muted">{entry.reason}</p>
            </li>
          ))}
        </ul>
      </section>

      <section className="plate p-5">
        <div className="flex items-center gap-2">
          <ShieldIcon className="size-4 text-warn" />
          <h2 className="text-15 font-semibold text-ink">Handle it like the database</h2>
        </div>
        <p className="mt-3 text-13 leading-relaxed text-ink-muted">
          The archive contains every customer record, and the users table with its bcrypt password
          hashes, so a restored instance keeps its sign-ins. Treat the file exactly as you would
          treat a database dump: encrypted storage, need-to-know access, and a deletion date.
        </p>
        <p className="mt-3 border-t hairline pt-3 text-12 leading-relaxed text-ink-faint">
          This is a custody artifact — proof that you can leave with your data — not a backup.
          Scheduled backups and restore drills use <span className="font-mono">pg_dump</span>.
        </p>
      </section>
    </div>
  );
}

export function VerificationStrip({ summary }: { summary: CustodyExportSummary }) {
  return (
    <section className="plate p-5">
      <div className="flex items-center gap-2">
        <FileIcon className="size-4 text-ink-muted" />
        <h2 className="text-15 font-semibold text-ink">Verify the checksums before you trust it</h2>
      </div>
      <p className="mt-2 text-13 leading-relaxed text-ink-muted">
        The archive ships <span className="font-mono">SHA256SUMS</span> and a manifest that lists
        every file's row count, byte size and SHA-256. Verify after unzipping:
      </p>
      <div className="well mt-3 space-y-1.5 overflow-x-auto px-3 py-2.5">
        <p className="whitespace-nowrap font-mono text-11 text-ink sm:text-12">
          <span className="text-ink-faint">$</span> sha256sum -c SHA256SUMS
        </p>
        <p className="whitespace-nowrap font-mono text-11 text-ink-muted sm:text-12">
          <span className="text-ink-faint">PS&gt;</span> Get-FileHash SHA256SUMS -Algorithm SHA256
        </p>
      </div>
      <p className="mt-3 text-12 text-ink-faint">
        Format version {summary.formatVersion} · Custotal {summary.custotalVersion} · snapshot taken{' '}
        {SNAPSHOT_FORMAT.format(new Date(summary.generatedAt))}
      </p>
    </section>
  );
}
