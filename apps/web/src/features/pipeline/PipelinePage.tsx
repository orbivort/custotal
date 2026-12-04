import { useId, useMemo, useState, type DragEvent } from 'react';
import { Link } from 'react-router';
import { PageHeader } from '../../components/PageHeader';
import { Button } from '../../components/ui/Button';
import { EmptyState, ErrorBanner, LoadingBlock } from '../../components/ui/Feedback';
import { Field, Select, Textarea } from '../../components/ui/Field';
import { FiltersDisclosure } from '../../components/ui/FiltersDisclosure';
import { Modal } from '../../components/ui/Modal';
import { ColumnsIcon, DownloadIcon, FilterIcon, PlusIcon } from '../../components/icons';
import { useToast } from '../../components/toast';
import { cn } from '../../lib/cn';
import { downloadCsv, toCsv } from '../../lib/csv';
import {
  formatCurrency,
  formatCurrencyWhole,
  formatDate,
  initials,
  valueLabel,
} from '../../lib/format';
import { useHorizontalOverflow, useMediaQuery, useQuery } from '../../lib/hooks';
import { useMeta } from '../meta/MetaContext';
import { useSession } from '../auth/SessionContext';
import { listOpportunities, moveOpportunityStage } from './opportunitiesApi';
import { OpportunityFormModal } from './OpportunityFormModal';
import type { ListResult, Opportunity, Stage } from '@custotal/contracts/domain';

/** Stage colour used by the board's column dot and by the stage control. */
function stageDotClass(stage?: Stage): string {
  if (stage?.classification === 'won') return 'bg-success';
  if (stage?.classification === 'lost') return 'bg-danger';
  return 'bg-forest';
}

/**
 * The one control for moving a deal, used by the board card, the phone row and
 * the list table.
 *
 * It replaces three different affordances (a bare select on the board, a
 * static badge in the list, nothing at all on a phone) with one that answers
 * the same question everywhere: "which stage is this in, and how do I
 * change it?". The classification dot keeps the colour that the badge carried,
 * and `focus-visible:outline-hidden` matters — every form control in the app
 * pairs the halo with it, and without it this control painted an outline *and*
 * a halo on the same focus.
 *
 * The stage list is always all stages, never the visible columns: a closed
 * stage that the board has hidden must still be reachable as a destination.
 */
function StageSelect({
  opp,
  stages,
  onMove,
  className,
}: {
  opp: Opportunity;
  stages: Stage[];
  onMove: (opp: Opportunity, stageId: string) => void;
  className?: string;
}) {
  const current = stages.find((s) => s.id === opp.stageId);
  return (
    <span className={cn('flex min-w-0 items-center gap-1.5', className)}>
      <span aria-hidden className={cn('size-2 shrink-0 rounded-full', stageDotClass(current))} />
      <select
        value={opp.stageId}
        onChange={(e) => onMove(opp, e.target.value)}
        aria-label={`Move ${opp.name} to stage`}
        // The border is transparent until the control is hovered, focused or
        // touched: at rest it reads as the deal's stage, not as a form field,
        // and a column of bordered selects would out-shout the values beside
        // them. A finger gets the border permanently, because it has no hover
        // to discover the affordance with.
        className="w-full min-w-0 cursor-pointer rounded-sm border border-transparent bg-transparent px-1.5 py-1 text-12 text-ink-muted transition-colors hover:border-line-strong focus:border-line-strong focus-visible:outline-hidden focus-visible:field-ring touch:border-line-strong touch:text-16"
      >
        {stages.map((s) => (
          <option key={s.id} value={s.id}>
            {s.name}
          </option>
        ))}
      </select>
    </span>
  );
}

export default function PipelinePage() {
  const { stages, stageById, accountName, userName, users } = useMeta();
  const { user } = useSession();
  const toast = useToast();

  const [view, setView] = useState<'board' | 'list'>('board');
  const [owner, setOwner] = useState('');
  const [stageFilter, setStageFilter] = useState('');
  const [hideClosed, setHideClosed] = useState(false);
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [formOpen, setFormOpen] = useState(false);
  const [editOpp, setEditOpp] = useState<Opportunity | null>(null);
  const [probMove, setProbMove] = useState<{ opp: Opportunity; toStage: Stage } | null>(null);
  const [lossMove, setLossMove] = useState<{ opp: Opportunity; toStage: Stage } | null>(null);
  const [lossReason, setLossReason] = useState('');

  const [sortKey, setSortKey] = useState<'value' | 'close' | 'stage' | 'owner'>('value');
  const [sortDesc, setSortDesc] = useState(true);

  // A phone gets rows, not a table that scrolls its own columns off the screen;
  // the breakpoint is the `md` one, expressed in the same units as the CSS so a
  // zoomed browser agrees with the stylesheet. `pointer: coarse` decides the
  // board's instructions, because a drag gesture does not exist on touch.
  const isPhone = useMediaQuery('(width < 48rem)');
  const coarsePointer = useMediaQuery('(pointer: coarse)');

  const { data, loading, error, errorIsFallback, refetch, setData } = useQuery<
    ListResult<Opportunity>
  >(() => listOpportunities());
  const opps = useMemo(() => data?.items ?? [], [data]);

  const columns = useMemo(() => [...stages].sort((a, b) => a.order - b.order), [stages]);
  const visible = useMemo(
    () =>
      opps.filter(
        (o) =>
          (!owner || o.ownerId === owner) &&
          (!stageFilter || o.stageId === stageFilter) &&
          // Closed stages drop their deals too, not just their columns: a total
          // that still counted them would contradict the board above it.
          (!hideClosed || stageById(o.stageId)?.classification === 'open'),
      ),
    [opps, owner, stageFilter, hideClosed, stageById],
  );

  // A stage the user explicitly filtered to stays visible even when it is
  // closed, so the filter can never produce a board with no columns at all.
  const boardColumns = useMemo(
    () =>
      hideClosed
        ? columns.filter((c) => c.classification === 'open' || c.id === stageFilter)
        : columns,
    [columns, hideClosed, stageFilter],
  );

  function moveStage(
    opp: Opportunity,
    toStageId: string,
    choice: 'keep' | 'default',
    lossReasonText?: string,
  ) {
    const toStage = stageById(toStageId);
    // Optimistic stage change; the server response reconciles the record.
    setData((prev) =>
      prev
        ? {
            ...prev,
            items: prev.items.map((o) =>
              o.id === opp.id
                ? {
                    ...o,
                    stageId: toStageId,
                    probability:
                      choice === 'keep'
                        ? o.probability
                        : (toStage?.winProbability ?? o.probability),
                    probabilityManual: choice === 'keep',
                    lossReason: toStage?.classification === 'lost' ? lossReasonText : undefined,
                  }
                : o,
            ),
          }
        : prev,
    );
    moveOpportunityStage(opp.id, {
      toStageId,
      probabilityChoice: choice,
      lossReason: lossReasonText,
    })
      .then((updated) =>
        setData((prev) =>
          prev
            ? { ...prev, items: prev.items.map((o) => (o.id === updated.id ? updated : o)) }
            : prev,
        ),
      )
      .catch((err: unknown) => {
        toast.show(err instanceof Error ? err.message : 'Move failed', 'error');
        void refetch();
      });
  }

  function handleMove(opp: Opportunity, toStageId: string) {
    const toStage = stageById(toStageId);
    if (!toStage || opp.stageId === toStageId) return;
    if (toStage.classification === 'lost') {
      setLossReason('');
      setLossMove({ opp, toStage });
    } else if (opp.probabilityManual) {
      setProbMove({ opp, toStage });
    } else {
      moveStage(opp, toStageId, 'default');
    }
  }

  function onColumnDrop(e: DragEvent<HTMLDivElement>, stageId: string) {
    e.preventDefault();
    const oppId = e.dataTransfer.getData('text/plain') || draggingId;
    const opp = opps.find((o) => o.id === oppId);
    if (opp) handleMove(opp, stageId);
    setDraggingId(null);
  }

  const sorted = useMemo(() => {
    const list = [...visible];
    list.sort((a, b) => {
      const av =
        sortKey === 'value'
          ? a.valueMinor
          : sortKey === 'close'
            ? a.expectedCloseDate
            : sortKey === 'stage'
              ? (stageById(a.stageId)?.order ?? 0)
              : userName(a.ownerId);
      const bv =
        sortKey === 'value'
          ? b.valueMinor
          : sortKey === 'close'
            ? b.expectedCloseDate
            : sortKey === 'stage'
              ? (stageById(b.stageId)?.order ?? 0)
              : userName(b.ownerId);
      return sortDesc ? (bv > av ? 1 : -1) : av > bv ? 1 : -1;
    });
    return list;
  }, [visible, sortKey, sortDesc, stageById, userName]);

  function toggleSort(key: typeof sortKey) {
    if (sortKey === key) setSortDesc((v) => !v);
    else {
      setSortKey(key);
      setSortDesc(key === 'stage' ? false : true);
    }
  }

  const canViewAllOwners =
    user?.role === 'manager' || user?.role === 'admin' || user?.role === 'readonly';

  // The board and the list both hide their overflow, so both measure it: the
  // board draws an edge fade, the table withdraws its "more columns" shadow
  // once it actually fits.
  const [boardRef, boardEdges] = useHorizontalOverflow<HTMLDivElement>([
    boardColumns.length,
    visible.length,
  ]);
  const [tableRef, tableEdges] = useHorizontalOverflow<HTMLDivElement>([sorted.length]);

  const totalValue = visible.reduce((s, o) => s + o.valueMinor, 0);
  const phoneList = view === 'list' && isPhone;

  function exportCsv() {
    const headers = ['Deal', 'Account', valueLabel('Value'), 'Close date', 'Stage', 'Owner'];
    const rows = sorted.map((o) => [
      o.name,
      accountName(o.accountId),
      (o.valueMinor / 100).toFixed(2),
      o.expectedCloseDate,
      stageById(o.stageId)?.name ?? '',
      userName(o.ownerId),
    ]);
    downloadCsv('pipeline.csv', toCsv(headers, rows));
    toast.show(`Exported ${sorted.length} deals`, 'success');
  }

  const boardId = useId();

  return (
    <div className="space-y-6 animate-fade-up">
      <PageHeader
        title="Pipeline"
        subtitle={
          coarsePointer
            ? 'Pick a stage on any card to move a deal. Swipe the board sideways to see the rest.'
            : 'Drag deals between stages, or use the stage selector on each card.'
        }
        actions={
          <>
            {/* Icon-only on a phone. The label stays in the accessibility tree,
                so the button keeps one name at every width and three actions
                plus the view switch still fit on one 320px row. */}
            <Button
              variant="secondary"
              onClick={exportCsv}
              disabled={visible.length === 0}
              className="px-3 sm:px-4"
            >
              <DownloadIcon className="size-4" />
              <span className="sr-only sm:not-sr-only">Export</span>
            </Button>
            {/* A segmented control, not two loose buttons: `aria-pressed` says
                which view is current, and the group says what the pair is. */}
            <div
              role="group"
              aria-label="View"
              className="flex rounded-lg border hairline bg-cream p-0.5"
            >
              <button
                type="button"
                aria-pressed={view === 'board'}
                onClick={() => setView('board')}
                className={cn(
                  'cursor-pointer rounded-md px-2.5 py-1.5 text-13 transition-colors sm:px-3 sm:text-sm',
                  'touch:min-h-11',
                  view === 'board' ? 'bg-forest text-paper' : 'text-ink-muted hover:text-ink',
                )}
              >
                Board
              </button>
              <button
                type="button"
                aria-pressed={view === 'list'}
                onClick={() => setView('list')}
                className={cn(
                  'cursor-pointer rounded-md px-2.5 py-1.5 text-13 transition-colors sm:px-3 sm:text-sm',
                  'touch:min-h-11',
                  view === 'list' ? 'bg-forest text-paper' : 'text-ink-muted hover:text-ink',
                )}
              >
                List
              </button>
            </div>
            <Button
              onClick={() => {
                setEditOpp(null);
                setFormOpen(true);
              }}
            >
              <PlusIcon className="size-4" /> New deal
            </Button>
          </>
        }
      />

      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <FiltersDisclosure
          activeCount={
            [canViewAllOwners ? owner : '', stageFilter].filter(Boolean).length +
            (hideClosed ? 1 : 0)
          }
        >
          {canViewAllOwners ? (
            <Select
              value={owner}
              onChange={(e) => setOwner(e.target.value)}
              className="w-full sm:w-48"
              aria-label="Filter by owner"
            >
              <option value="">All owners</option>
              {users.map((u) => (
                <option key={u.id} value={u.id}>
                  {u.name}
                </option>
              ))}
            </Select>
          ) : null}
          <Select
            value={stageFilter}
            onChange={(e) => setStageFilter(e.target.value)}
            className="w-full sm:w-44"
            aria-label="Filter by stage"
          >
            <option value="">All stages</option>
            {columns.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </Select>
          {/* Six open+closed columns cannot all fit a 1280px laptop next to the
              rail; closing two of them can. Opt-in, because it changes what the
              total below reports. */}
          <label className="flex cursor-pointer items-center gap-2 rounded-md border hairline bg-cream px-3 py-2 text-13 font-medium text-ink-muted transition-colors touch:min-h-11 hover:text-ink">
            <input
              type="checkbox"
              checked={hideClosed}
              onChange={(e) => setHideClosed(e.target.checked)}
              className="size-4 accent-forest"
            />
            Hide closed stages
          </label>
        </FiltersDisclosure>
        {/* The running total is the headline of this screen, so it is set as
            one: a figure at heading size, with the deals and the label as its
            caption. Inline at every width — it is the number this page exists
            to answer. */}
        <p className="flex items-baseline gap-2">
          <span className="font-display text-19 font-semibold text-ink">
            {formatCurrencyWhole(totalValue)}
          </span>
          <span className="text-12 text-ink-faint">
            {visible.length} {visible.length === 1 ? 'deal' : 'deals'} · total value
          </span>
        </p>
      </div>

      {error ? (
        <ErrorBanner message={errorIsFallback ? 'Failed to load' : error} />
      ) : loading ? (
        <LoadingBlock />
      ) : view === 'list' && sorted.length === 0 ? (
        // The board always has columns to show, but a list with no rows is an
        // empty table: headers over nothing reads as a broken screen.
        owner || stageFilter || hideClosed ? (
          <EmptyState
            variant="panel"
            icon={<FilterIcon className="size-5" />}
            title="No deals match these filters"
            description="Nothing in the pipeline fits the current owner, stage and status filters."
            action={
              <Button
                variant="secondary"
                onClick={() => {
                  setOwner('');
                  setStageFilter('');
                  setHideClosed(false);
                }}
              >
                Clear filters
              </Button>
            }
          />
        ) : (
          <EmptyState
            variant="panel"
            icon={<ColumnsIcon className="size-5" />}
            title="No deals yet"
            description="A deal tracks one opportunity through the stages of the pipeline, from first contact to closed."
            action={
              <Button
                onClick={() => {
                  setEditOpp(null);
                  setFormOpen(true);
                }}
              >
                <PlusIcon className="size-4" /> New deal
              </Button>
            }
          />
        )
      ) : view === 'board' ? (
        boardColumns.length === 0 ? (
          <EmptyState
            variant="panel"
            icon={<ColumnsIcon className="size-5" />}
            title="Closed stages are hidden"
            description="Every column left on this board is a closed stage."
            action={
              <Button variant="secondary" onClick={() => setHideClosed(false)}>
                Show closed stages
              </Button>
            }
          />
        ) : (
          // Bleeds to the page gutter on phones so the swipe is edge-to-edge,
          // and snaps column-to-column instead of stopping mid-card. The bleed
          // lives on this wrapper (not the scroller) so the edge fades below
          // line up with the board's own edges at every width.
          //
          // From `sm` up the board becomes an equal-width grid instead of a row
          // of fixed 18rem columns. `minmax(14rem,1fr)` gives every stage the
          // same share of whatever width exists and only falls back to a scroll
          // once 14rem per stage genuinely does not fit. Six stages need 1424px,
          // so a laptop between 1024 and 1735 does scroll — which is why the
          // region is focusable (arrow keys scroll it, WCAG 2.1.1), why it has a
          // label, and why both edges are faded while content remains behind
          // them.
          <div className="relative -mx-4 sm:mx-0">
            <div
              ref={boardRef}
              role="region"
              aria-label="Pipeline stages"
              tabIndex={0}
              // `scroll-pl-4` is what keeps `snap-start` from cancelling the
              // gutter: without it the first column snaps flush to the screen
              // edge and its border is clipped by the viewport.
              className="flex snap-x snap-mandatory scroll-pl-4 gap-4 overflow-x-auto overscroll-x-contain px-4 pb-4 sm:grid sm:grid-flow-col sm:auto-cols-[minmax(14rem,1fr)] sm:scroll-pl-0 sm:px-0"
            >
              {boardColumns.map((stage) => {
                const stageOpps = visible.filter((o) => o.stageId === stage.id);
                const stageValue = stageOpps.reduce((s, o) => s + o.valueMinor, 0);
                const labelId = `${boardId}-${stage.id}`;
                return (
                  <div
                    key={stage.id}
                    data-stage-id={stage.id}
                    role="group"
                    aria-labelledby={labelId}
                    onDragOver={(e) => e.preventDefault()}
                    onDrop={(e) => onColumnDrop(e, stage.id)}
                    // Narrower than a full column on a phone so the next one
                    // peeks in and the horizontal scroll is discoverable. The
                    // width utilities are dropped at `sm`, where the grid track
                    // decides.
                    className="flex w-[85vw] max-w-72 shrink-0 snap-start flex-col rounded-xl border hairline bg-surface-tint sm:w-auto sm:max-w-none sm:shrink"
                  >
                    {/* The stage name is the board's real heading, so it is an
                        `h2`: a screen reader can list the six stages instead of
                        hearing one long run of cards. The name truncates rather
                        than wrapping — stage names are user data, and three
                        lines of them would drag the whole header band down. */}
                    <div className="flex items-start justify-between gap-2 border-b hairline px-3 py-2.5">
                      <h2
                        id={labelId}
                        className="flex min-w-0 items-start gap-2 text-sm leading-5 tracking-normal"
                      >
                        <span
                          aria-hidden
                          className={cn(
                            'mt-1.5 size-2 shrink-0 rounded-full',
                            stageDotClass(stage),
                          )}
                        />
                        <span className="min-w-0 truncate" title={stage.name}>
                          {stage.name}
                        </span>
                        <span className="shrink-0 text-12 text-ink-faint">{stageOpps.length}</span>
                      </h2>
                      <span className="shrink-0 text-12 text-ink-faint">
                        {formatCurrency(stageValue)}
                      </span>
                    </div>
                    {/* Capped on a pointer device: a stage with thirty deals
                        used to stretch the page until the board's own
                        horizontal scrollbar was a screen and a half away. */}
                    <div className="flex min-h-24 flex-1 flex-col gap-2 p-2 sm:max-h-[65vh] sm:overflow-y-auto sm:overscroll-contain">
                      {stageOpps.length === 0 ? (
                        // "Drop a deal here" is only an instruction while a card
                        // is actually in hand. On an empty board it advertised a
                        // gesture that had nothing to start it, so each column
                        // states the fact until a drag begins.
                        <div
                          className={cn(
                            'flex min-h-16 flex-col items-center justify-center rounded-lg border border-dashed px-2 py-4 text-center transition-colors',
                            draggingId ? 'border-forest/40 bg-forest/5' : 'border-line-strong',
                          )}
                        >
                          <p className="text-12 text-ink-faint">
                            {draggingId ? 'Drop to move here' : 'No deals in this stage'}
                          </p>
                        </div>
                      ) : (
                        <ul role="list" className="flex flex-col gap-2">
                          {stageOpps.map((o) => (
                            <li
                              key={o.id}
                              draggable
                              onDragStart={(e) => {
                                e.dataTransfer.setData('text/plain', o.id);
                                setDraggingId(o.id);
                              }}
                              onDragEnd={() => setDraggingId(null)}
                              className={cn(
                                'rounded-lg border hairline bg-cream p-3 shadow-sm transition-shadow hover:shadow-md',
                                draggingId === o.id && 'opacity-50',
                              )}
                            >
                              <Link to={`/opportunities/${o.id}`} className="block">
                                <p className="text-sm font-medium text-ink hover:text-forest">
                                  {o.name}
                                </p>
                                <p className="mt-0.5 truncate text-12 text-ink-faint">
                                  {accountName(o.accountId)}
                                </p>
                                <p className="mt-2 font-display text-17 font-semibold text-ink">
                                  {formatCurrency(o.valueMinor, o.currency)}
                                </p>
                              </Link>
                              {/* Owner and close date share one line; the stage
                                  selector takes its own. A 15rem card cannot
                                  hold an avatar, "Dec 19, 2026" and a selector
                                  naming "Negotiation" on one row without
                                  ellipsizing the year away. */}
                              <div className="mt-2 space-y-1.5 border-t hairline pt-2">
                                <div className="flex min-w-0 items-center gap-1.5">
                                  <span className="flex size-5 shrink-0 items-center justify-center rounded-full bg-forest/15 text-9 font-semibold text-forest touch:text-11">
                                    {initials(userName(o.ownerId))}
                                  </span>
                                  <span className="truncate text-12 text-ink-faint">
                                    {formatDate(o.expectedCloseDate)}
                                  </span>
                                </div>
                                <StageSelect opp={o} stages={columns} onMove={handleMove} />
                              </div>
                            </li>
                          ))}
                          {/* A populated column gave no drop target at all while
                              a card was in flight — only empty columns lit up.
                              The slot states the same thing the empty state
                              does, at the end of the list. */}
                          {draggingId ? (
                            <li
                              aria-hidden
                              className="flex min-h-12 items-center justify-center rounded-lg border border-dashed border-forest/40 bg-forest/5 text-12 text-ink-faint"
                            >
                              Drop here
                            </li>
                          ) : null}
                        </ul>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
            {/* Both edges are always in the DOM and only fade in when content
                actually hides behind them, so the board never claims more than
                it has. */}
            <div
              aria-hidden
              data-edge="start"
              data-active={boardEdges.start}
              className="scroll-fade"
            />
            <div aria-hidden data-edge="end" data-active={boardEdges.end} className="scroll-fade" />
          </div>
        )
      ) : phoneList ? (
        // A table at 390px puts 47% of its columns off-screen and slices the
        // date it stops on. A row that stacks is the honest shape: every field
        // the table shows is present, in one readable column, with no
        // horizontal scroll and no pinned column eating half the width.
        <>
          <div className="flex items-center gap-2">
            <Select
              value={sortKey}
              onChange={(e) => toggleSort(e.target.value as typeof sortKey)}
              aria-label="Sort deals by"
              className="min-w-0 flex-1"
            >
              <option value="value">Value</option>
              <option value="close">Close date</option>
              <option value="stage">Stage</option>
              <option value="owner">Owner</option>
            </Select>
            <Button
              variant="secondary"
              onClick={() => setSortDesc((v) => !v)}
              aria-label={sortDesc ? 'Sorted descending. Sort ascending' : 'Sort descending'}
              className="shrink-0"
            >
              <span aria-hidden>{sortDesc ? '↓' : '↑'}</span>
            </Button>
          </div>
          <ul role="list" className="divide-y hairline plate overflow-hidden">
            {sorted.map((o) => (
              <li key={o.id} className="space-y-2 p-3">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <Link
                      to={`/opportunities/${o.id}`}
                      className="block font-medium text-ink hover:text-forest"
                    >
                      {o.name}
                    </Link>
                    <p className="truncate text-12 text-ink-faint">{accountName(o.accountId)}</p>
                  </div>
                  <span className="shrink-0 font-display text-17 font-semibold text-ink">
                    {formatCurrency(o.valueMinor, o.currency)}
                  </span>
                </div>
                <p className="flex items-center gap-1.5 text-12 text-ink-faint">
                  <span className="flex size-5 shrink-0 items-center justify-center rounded-full bg-forest/15 text-9 font-semibold text-forest touch:text-11">
                    {initials(userName(o.ownerId))}
                  </span>
                  <span className="truncate">{userName(o.ownerId)}</span>
                  <span aria-hidden>·</span>
                  <span className="shrink-0">{formatDate(o.expectedCloseDate)}</span>
                </p>
                <StageSelect opp={o} stages={columns} onMove={handleMove} />
              </li>
            ))}
          </ul>
        </>
      ) : (
        // Every column is meaningful here (unlike the contacts table, which
        // drops two below `md`), so the list scrolls sideways rather than
        // squashing the deal names to nothing. The value, date, stage and owner
        // cells refuse to wrap: a table that breaks "Jan 18, 2027" across two
        // lines reads as broken, and scrolling is the cheaper cost.
        <div ref={tableRef} data-overflowing={tableEdges.end} className="scroll-x plate">
          <table className="w-full min-w-168 text-left text-sm">
            <thead>
              <tr className="border-b hairline text-12 uppercase tracking-label text-ink-faint">
                <th className="pin min-w-52 px-5 py-3 font-semibold">Deal</th>
                <th
                  className="whitespace-nowrap px-5 py-3 font-semibold"
                  aria-sort={sortKey === 'value' ? (sortDesc ? 'descending' : 'ascending') : 'none'}
                >
                  <button
                    onClick={() => toggleSort('value')}
                    className="-mx-1 -my-1 inline-flex cursor-pointer items-center gap-1 px-1 py-1 hover:text-ink"
                  >
                    Value{' '}
                    <span aria-hidden>{sortKey === 'value' ? (sortDesc ? '↓' : '↑') : ''}</span>
                  </button>
                </th>
                <th
                  className="whitespace-nowrap px-5 py-3 font-semibold"
                  aria-sort={sortKey === 'close' ? (sortDesc ? 'descending' : 'ascending') : 'none'}
                >
                  <button
                    onClick={() => toggleSort('close')}
                    className="-mx-1 -my-1 inline-flex cursor-pointer items-center gap-1 px-1 py-1 hover:text-ink"
                  >
                    Close date{' '}
                    <span aria-hidden>{sortKey === 'close' ? (sortDesc ? '↓' : '↑') : ''}</span>
                  </button>
                </th>
                <th
                  className="whitespace-nowrap px-5 py-3 font-semibold"
                  aria-sort={sortKey === 'stage' ? (sortDesc ? 'descending' : 'ascending') : 'none'}
                >
                  <button
                    onClick={() => toggleSort('stage')}
                    className="-mx-1 -my-1 inline-flex cursor-pointer items-center gap-1 px-1 py-1 hover:text-ink"
                  >
                    Stage{' '}
                    <span aria-hidden>{sortKey === 'stage' ? (sortDesc ? '↓' : '↑') : ''}</span>
                  </button>
                </th>
                <th
                  className="whitespace-nowrap px-5 py-3 font-semibold"
                  aria-sort={sortKey === 'owner' ? (sortDesc ? 'descending' : 'ascending') : 'none'}
                >
                  <button
                    onClick={() => toggleSort('owner')}
                    className="-mx-1 -my-1 inline-flex cursor-pointer items-center gap-1 px-1 py-1 hover:text-ink"
                  >
                    Owner{' '}
                    <span aria-hidden>{sortKey === 'owner' ? (sortDesc ? '↓' : '↑') : ''}</span>
                  </button>
                </th>
              </tr>
            </thead>
            <tbody className="divide-y hairline">
              {sorted.map((o) => (
                <tr key={o.id} className="transition-colors hover:bg-fill">
                  <td className="pin min-w-52 px-5 py-3.5">
                    <Link
                      to={`/opportunities/${o.id}`}
                      className="font-medium text-ink hover:text-forest"
                    >
                      {o.name}
                    </Link>
                    <p className="text-12 text-ink-faint">{accountName(o.accountId)}</p>
                  </td>
                  <td className="whitespace-nowrap px-5 py-3.5 font-medium text-ink">
                    {formatCurrency(o.valueMinor, o.currency)}
                  </td>
                  <td className="whitespace-nowrap px-5 py-3.5 text-ink-muted">
                    {formatDate(o.expectedCloseDate)}
                  </td>
                  {/* A fixed width, because `w-full` inside an auto-layout
                      table resolves against whatever is left over and a native
                      select clips its text instead of ellipsizing: at tablet
                      width every stage read "Qua" / "Pro" / "Neg". The column
                      therefore claims the width the longest stage name needs
                      and the table scrolls for the rest. */}
                  <td className="whitespace-nowrap px-3 py-3.5">
                    <StageSelect opp={o} stages={columns} onMove={handleMove} className="w-36" />
                  </td>
                  <td className="whitespace-nowrap px-5 py-3.5 text-ink-muted">
                    {userName(o.ownerId)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <OpportunityFormModal
        open={formOpen}
        onClose={() => setFormOpen(false)}
        opportunity={editOpp}
        onSaved={() => void refetch()}
      />

      <Modal
        open={Boolean(probMove)}
        onClose={() => setProbMove(null)}
        title="Update probability?"
        footer={
          <>
            <Button variant="ghost" onClick={() => setProbMove(null)}>
              Cancel
            </Button>
            <Button
              variant="secondary"
              onClick={() => {
                if (probMove) moveStage(probMove.opp, probMove.toStage.id, 'default');
                setProbMove(null);
              }}
            >
              Use {probMove?.toStage.winProbability}%
            </Button>
            <Button
              onClick={() => {
                if (probMove) moveStage(probMove.opp, probMove.toStage.id, 'keep');
                setProbMove(null);
              }}
            >
              Keep {probMove?.opp.probability}%
            </Button>
          </>
        }
      >
        <p className="text-sm text-ink-muted">
          Moving to <span className="font-medium text-ink">{probMove?.toStage.name}</span> would
          normally set the probability to{' '}
          <span className="font-medium text-ink">{probMove?.toStage.winProbability}%</span>. You
          previously set a manual value of{' '}
          <span className="font-medium text-ink">{probMove?.opp.probability}%</span>.
        </p>
      </Modal>

      <Modal
        open={Boolean(lossMove)}
        onClose={() => setLossMove(null)}
        title="Mark as lost"
        footer={
          <>
            <Button variant="ghost" onClick={() => setLossMove(null)}>
              Cancel
            </Button>
            <Button
              variant="danger"
              onClick={() => {
                if (lossMove) moveStage(lossMove.opp, lossMove.toStage.id, 'default', lossReason);
                setLossMove(null);
              }}
            >
              Mark lost
            </Button>
          </>
        }
      >
        <Field label="Loss reason (optional)" htmlFor="loss-reason">
          <Textarea
            id="loss-reason"
            value={lossReason}
            onChange={(e) => setLossReason(e.target.value)}
            placeholder="Why was this deal lost?"
          />
        </Field>
      </Modal>
    </div>
  );
}
