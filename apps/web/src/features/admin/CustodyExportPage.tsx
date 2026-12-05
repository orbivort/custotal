// Custody export (P0 item 2): the admin page behind "one action, one archive".
//
// The page is an evidence sheet, not a download button: it names the file that
// will be produced, counts what will be inside it (including the trash), states
// what is deliberately left out, and shows how to verify the result. The visual
// language stays inside the app's existing paper-and-navy system — one brass
// accent marks the omissions so they read as seals, not warnings.
import { useState } from 'react';
import { PageHeader } from '../../components/PageHeader';
import { Button } from '../../components/ui/Button';
import { ErrorBanner, LoadingBlock, Spinner } from '../../components/ui/Feedback';
import { DownloadIcon, ServerIcon } from '../../components/icons';
import { useToast } from '../../components/toast';
import { useQuery } from '../../lib/hooks';
import type { CustodyExportSummary } from '@custotal/contracts/domain';
import { AdminNav } from './AdminNav';
import { downloadCustodyArchive, getCustodyExportSummary } from './adminApi';
import { ContentsTable, Omissions, Stat, VerificationStrip } from './CustodyExportSections';

const SNAPSHOT_FORMAT = new Intl.DateTimeFormat('en-US', {
  dateStyle: 'medium',
  timeStyle: 'medium',
});

/** The filename the API will choose for an export taken at `iso`. */
function archiveName(iso: string): string {
  return `custotal-custody-${iso.replace(/[:.]/g, '-')}-v1.zip`;
}

export default function CustodyExportPage() {
  const toast = useToast();
  const [exporting, setExporting] = useState(false);
  const { data, loading, isFetching, error, errorIsFallback, refetch } =
    useQuery<CustodyExportSummary>(getCustodyExportSummary);

  async function download() {
    setExporting(true);
    try {
      await downloadCustodyArchive();
      toast.show('Custody archive exported.', 'success');
    } catch (err: unknown) {
      toast.show(err instanceof Error ? err.message : 'Export failed', 'error');
    } finally {
      setExporting(false);
    }
  }

  return (
    <div className="space-y-6 animate-fade-up">
      <PageHeader
        title="Custody export"
        subtitle="Every record in this workspace, in open formats, with counts and checksums you can verify."
        actions={
          // One export-button recipe for the whole admin section (Audit trail and
          // the reports use it too): a quiet secondary outline, small, with the
          // download icon leading. A filled primary here would out-rank the page's
          // own content and disagree with every other export action in the app.
          <Button
            variant="secondary"
            size="sm"
            onClick={() => void download()}
            disabled={exporting || !data}
          >
            {exporting ? <Spinner /> : <DownloadIcon className="size-4" />}
            {exporting ? 'Assembling archive…' : 'Export archive'}
          </Button>
        }
      />

      <AdminNav />

      {error ? (
        <div className="space-y-3">
          <ErrorBanner message={errorIsFallback ? 'Failed to load the export preview' : error} />
          <Button variant="secondary" size="sm" onClick={() => void refetch()}>
            Retry
          </Button>
        </div>
      ) : loading || !data ? (
        <LoadingBlock label="Counting records…" />
      ) : (
        <>
          <div className="grid gap-4 lg:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)]">
            <section className="plate p-5">
              <p className="eyebrow">Sealed archive</p>
              <div className="mt-2 flex items-start gap-3">
                <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-forest/10 text-forest">
                  <ServerIcon className="size-5" />
                </span>
                <div className="min-w-0">
                  <h2 className="font-display text-lg font-semibold text-ink">
                    One file, everything inside
                  </h2>
                  <p className="mt-1 text-13 leading-relaxed text-ink-muted">
                    JSON is the restorable copy; CSV is for a spreadsheet. Both carry every row,
                    including soft-deleted records, and a manifest lists what is in each file.
                  </p>
                </div>
              </div>

              <p className="well mt-4 break-all px-3 py-2 font-mono text-12 text-ink">
                {archiveName(data.generatedAt)}
              </p>
              <p className="mt-1.5 text-11 text-ink-faint">
                Example name — the real timestamp is stamped in UTC when the download starts.
              </p>

              <dl className="mt-4 grid grid-cols-[max-content_1fr] items-baseline gap-x-4 gap-y-2 text-12">
                <dt className="text-ink-faint">Format version</dt>
                <dd className="font-mono text-ink">v{data.formatVersion}</dd>
                <dt className="text-ink-faint">Application</dt>
                <dd className="font-mono text-ink">Custotal {data.custotalVersion}</dd>
                <dt className="text-ink-faint">Preview taken</dt>
                <dd className="font-mono text-ink">
                  {SNAPSHOT_FORMAT.format(new Date(data.generatedAt))}
                </dd>
              </dl>

              <p className="mt-4 border-t hairline pt-3 text-12 leading-relaxed text-ink-faint">
                Generated on demand, streamed straight to this browser. Nothing is written to disk
                on the server, and exports are not added to the audit trail.
              </p>
            </section>

            <section className="plate flex h-full flex-col p-5">
              <p className="eyebrow">At a glance</p>
              <div className="mt-1 flex items-baseline justify-between gap-2">
                <h2 className="font-display text-lg font-semibold text-ink">Snapshot totals</h2>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => void refetch()}
                  disabled={isFetching}
                  className="-mr-2 shrink-0"
                >
                  {isFetching ? 'Refreshing…' : 'Refresh counts'}
                </Button>
              </div>
              <div className="mt-3 grid gap-3 sm:grid-cols-3 sm:gap-4">
                <Stat label="Entities" value={data.totals.entities} sub="tables in the archive" />
                <Stat label="Records" value={data.totals.rows} sub="rows written as JSON + CSV" />
                <Stat
                  label="In trash"
                  value={data.totals.deletedRows}
                  sub="soft-deleted, still included"
                />
              </div>
              <dl className="mt-4 grid grid-cols-[max-content_1fr] gap-x-4 gap-y-1.5 border-t hairline pt-3 text-12">
                <dt className="text-ink-faint">Formats</dt>
                <dd className="text-ink">JSON · CSV for each entity</dd>
                <dt className="text-ink-faint">Integrity</dt>
                <dd className="text-ink">SHA-256 in the manifest and SHA256SUMS</dd>
                <dt className="text-ink-faint">Excluded</dt>
                <dd className="text-ink">{data.excluded.length} tables — never exported</dd>
              </dl>
              <p className="mt-auto border-t hairline pt-3 text-12 leading-relaxed text-ink-faint">
                Counts are a snapshot: a colleague saving a record while the archive is assembled
                can make the file differ by a row. The manifest inside the file is authoritative.
              </p>
            </section>
          </div>

          <section className="plate overflow-hidden">
            <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 px-4 pb-3 pt-4">
              <h2 className="text-15 font-semibold text-ink">Contents</h2>
              <p className="text-12 text-ink-faint">
                JSON + CSV for each entity — restore in the numbered order
              </p>
            </div>
            <ContentsTable summary={data} />
          </section>

          <Omissions summary={data} />

          <VerificationStrip summary={data} />
        </>
      )}
    </div>
  );
}
