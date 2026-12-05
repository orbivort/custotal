import { useMemo, useState, type FormEvent } from 'react';
import { useSearchParams } from 'react-router';
import { PageHeader } from '../../components/PageHeader';
import { Button } from '../../components/ui/Button';
import { EmptyState, ErrorBanner, LoadingBlock, Spinner } from '../../components/ui/Feedback';
import { Input, Select } from '../../components/ui/Field';
import { Pagination } from '../../components/ui/Pagination';
import { DownloadIcon, HistoryIcon } from '../../components/icons';
import { useToast } from '../../components/toast';
import { useQuery } from '../../lib/hooks';
import {
  AUDIT_ACTIONS,
  AUDIT_ENTITIES,
  isAuditAction,
  isAuditEntity,
} from '@custotal/contracts/validation';
import type {
  AuditAction,
  AuditEntity,
  AuditExportFormat,
  AuditFilter,
  AuditTrailPayload,
  User,
} from '@custotal/contracts/domain';
import { useMeta } from '../meta/MetaContext';
import { AdminNav } from './AdminNav';
import { AuditLedger } from './AuditLedger';
import { actionLabel, entityLabel } from './AuditTrailView';
import { exportAuditTrail, listAuditEvents } from './adminApi';

const PAGE_SIZE = 25;

interface FilterDraft {
  actorId: string;
  entity: string;
  action: string;
  from: string;
  to: string;
}

function draftFromFilters(filter: AuditFilter): FilterDraft {
  return {
    actorId: filter.actorId ?? '',
    entity: filter.entity ?? '',
    action: filter.action ?? '',
    from: filter.from ?? '',
    to: filter.to ?? '',
  };
}

/**
 * The applied filters live in the URL, so a filtered trail can be bookmarked,
 * reloaded or pasted into a ticket. Unknown values are dropped rather than sent
 * to the API, which would answer with a 400.
 */
function filtersFromParams(params: URLSearchParams): AuditFilter {
  const actorId = params.get('actorId');
  const entity = params.get('entity');
  const action = params.get('action');
  const from = params.get('from');
  const to = params.get('to');
  return {
    ...(actorId ? { actorId } : {}),
    ...(entity && isAuditEntity(entity) ? { entity } : {}),
    ...(action && isAuditAction(action) ? { action } : {}),
    ...(from ? { from } : {}),
    ...(to ? { to } : {}),
  };
}

function toParams(filter: AuditFilter): URLSearchParams {
  const params = new URLSearchParams();
  if (filter.actorId) params.set('actorId', filter.actorId);
  if (filter.entity) params.set('entity', filter.entity);
  if (filter.action) params.set('action', filter.action);
  if (filter.from) params.set('from', filter.from);
  if (filter.to) params.set('to', filter.to);
  return params;
}

/**
 * The filter form owns its draft until submitted. It is remounted (by `key`) when
 * the URL changes, which is how back/forward and a pasted link keep the controls
 * in step with the trail without an effect.
 */
function AuditFilters({
  applied,
  users,
  onApply,
  onReset,
}: {
  applied: AuditFilter;
  users: User[];
  onApply: (filter: AuditFilter) => void;
  onReset: () => void;
}) {
  const [draft, setDraft] = useState<FilterDraft>(() => draftFromFilters(applied));

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    onApply({
      ...(draft.actorId ? { actorId: draft.actorId } : {}),
      ...(draft.entity ? { entity: draft.entity as AuditEntity } : {}),
      ...(draft.action ? { action: draft.action as AuditAction } : {}),
      ...(draft.from ? { from: draft.from } : {}),
      ...(draft.to ? { to: draft.to } : {}),
    });
  }

  return (
    <form onSubmit={submit} className="plate p-4" aria-label="Audit filters">
      {/* One toolbar, not a form stacked over a button row: at xl the actions sit on
          the field baseline, so the plate stays two lines tall and reads as a filter
          bar rather than a panel. */}
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-[repeat(5,minmax(0,1fr))_auto] xl:items-end">
        <label className="space-y-1.5">
          <span className="block text-sm font-medium text-ink-muted">Actor</span>
          <Select
            value={draft.actorId}
            onChange={(e) => setDraft((d) => ({ ...d, actorId: e.target.value }))}
          >
            <option value="">Anyone</option>
            {users.map((user) => (
              <option key={user.id} value={user.id}>
                {user.name}
              </option>
            ))}
          </Select>
        </label>
        <label className="space-y-1.5">
          <span className="block text-sm font-medium text-ink-muted">Record</span>
          <Select
            value={draft.entity}
            onChange={(e) => setDraft((d) => ({ ...d, entity: e.target.value }))}
          >
            <option value="">Any record</option>
            {AUDIT_ENTITIES.map((entity) => (
              <option key={entity} value={entity}>
                {entityLabel(entity)}
              </option>
            ))}
          </Select>
        </label>
        <label className="space-y-1.5">
          <span className="block text-sm font-medium text-ink-muted">Action</span>
          <Select
            value={draft.action}
            onChange={(e) => setDraft((d) => ({ ...d, action: e.target.value }))}
          >
            <option value="">Any action</option>
            {AUDIT_ACTIONS.map((action) => (
              <option key={action} value={action} className="capitalize">
                {actionLabel(action)}
              </option>
            ))}
          </Select>
        </label>
        <label className="space-y-1.5">
          <span className="block text-sm font-medium text-ink-muted">From</span>
          <Input
            type="date"
            value={draft.from}
            onChange={(e) => setDraft((d) => ({ ...d, from: e.target.value }))}
          />
        </label>
        <label className="space-y-1.5">
          <span className="block text-sm font-medium text-ink-muted">To</span>
          <Input
            type="date"
            value={draft.to}
            onChange={(e) => setDraft((d) => ({ ...d, to: e.target.value }))}
          />
        </label>
        <div className="flex items-center gap-2 sm:col-span-2 xl:col-span-1">
          <Button type="submit" size="sm">
            Apply filters
          </Button>
          <Button type="button" variant="ghost" size="sm" onClick={onReset}>
            Reset
          </Button>
        </div>
      </div>
    </form>
  );
}

export default function AuditPage() {
  const toast = useToast();
  const { users } = useMeta();
  const [params, setParams] = useSearchParams();
  const filters = useMemo(() => filtersFromParams(params), [params]);
  const urlKey = params.toString();
  const [page, setPage] = useState(1);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [exporting, setExporting] = useState<AuditExportFormat | null>(null);

  const { data, loading, error, errorIsFallback, refetch } = useQuery<AuditTrailPayload>(
    () => listAuditEvents({ ...filters, page, pageSize: PAGE_SIZE }),
    [filters, page],
  );

  function apply(next: AuditFilter) {
    setPage(1);
    setExpandedId(null);
    setParams(toParams(next));
  }

  function reset() {
    setParams(new URLSearchParams());
    setPage(1);
    setExpandedId(null);
  }

  async function exportTrail(format: AuditExportFormat) {
    setExporting(format);
    try {
      await exportAuditTrail(format, filters);
    } catch (err: unknown) {
      toast.show(err instanceof Error ? err.message : 'Export failed', 'error');
    } finally {
      setExporting(null);
    }
  }

  const applied = [
    filters.actorId ? (users.find((u) => u.id === filters.actorId)?.name ?? 'Unknown actor') : null,
    filters.entity ? entityLabel(filters.entity) : null,
    filters.action ? actionLabel(filters.action) : null,
    filters.from || filters.to ? `${filters.from || '…'} to ${filters.to || '…'}` : null,
  ].filter(Boolean);

  const total = data?.total ?? 0;
  const hasData = Boolean(data && data.items.length > 0);
  const exportDisabled = !hasData || exporting !== null;

  return (
    <div className="space-y-6 animate-fade-up">
      <PageHeader
        title="Audit trail"
        subtitle="Every change, who made it, and what the record looked like before. Records are appended, never edited."
        actions={
          <>
            <Button
              variant="secondary"
              size="sm"
              onClick={() => void exportTrail('csv')}
              disabled={exportDisabled}
            >
              {exporting === 'csv' ? <Spinner /> : <DownloadIcon className="size-4" />}
              Export CSV
            </Button>
            <Button
              variant="secondary"
              size="sm"
              onClick={() => void exportTrail('json')}
              disabled={exportDisabled}
            >
              {exporting === 'json' ? <Spinner /> : <DownloadIcon className="size-4" />}
              Export JSON
            </Button>
          </>
        }
      />

      <AdminNav />

      <AuditFilters key={urlKey} applied={filters} users={users} onApply={apply} onReset={reset} />

      {error ? (
        <div className="space-y-3">
          <ErrorBanner message={errorIsFallback ? 'Failed to load the audit trail' : error} />
          <Button variant="secondary" size="sm" onClick={() => void refetch()}>
            Retry
          </Button>
        </div>
      ) : loading ? (
        <LoadingBlock label="Loading the trail…" />
      ) : !hasData ? (
        applied.length > 0 ? (
          <EmptyState
            icon={<HistoryIcon className="size-5" />}
            title="No events match these filters"
            description="Nothing in the recorded trail fits this combination of actor, record, action and dates."
            action={
              <Button variant="secondary" size="sm" onClick={reset}>
                Reset filters
              </Button>
            }
          />
        ) : (
          <EmptyState
            icon={<HistoryIcon className="size-5" />}
            title="No changes recorded yet"
            description="The first edit, sign-in or import in this workspace will appear here, with its before and after."
          />
        )
      ) : (
        <>
          <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-2">
            <p className="text-13 text-ink-faint">
              <span className="font-medium text-ink">{total}</span>{' '}
              {total === 1 ? 'event' : 'events'}
              {applied.length > 0
                ? ` · filtered by ${applied.join(' · ')}`
                : ' · showing everything'}
            </p>
            {/* The table is read in local time; saying so is the difference between a
                timestamp that can be quoted in an incident and one that cannot. */}
            <p className="text-12 text-ink-faint">Times are local to this browser</p>
          </div>

          <AuditLedger
            events={data?.items ?? []}
            expandedId={expandedId}
            onToggle={(id) => setExpandedId((current) => (current === id ? null : id))}
            footer={
              <Pagination page={page} pageSize={PAGE_SIZE} total={total} onChange={setPage} />
            }
          />

          <p className="text-12 text-ink-faint">
            The trail begins when this version was installed; earlier changes are not backfilled.
            Reads and exports are not themselves recorded.
          </p>
        </>
      )}
    </div>
  );
}
