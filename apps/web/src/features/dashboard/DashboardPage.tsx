import { Link } from 'react-router';
import { PageHeader } from '../../components/PageHeader';
import { Badge } from '../../components/ui/Badge';
import { EmptyState, LoadingBlock } from '../../components/ui/Feedback';
import { CheckCircleIcon, ChevronRightIcon, ClockIcon, ColumnsIcon } from '../../components/icons';
import {
  formatCurrency,
  formatDate,
  greeting,
  isOverdue,
  monthKeyOf,
  todayISO,
} from '../../lib/format';
import { useQuery } from '../../lib/hooks';
import { useSession } from '../auth/SessionContext';
import { useMeta } from '../meta/MetaContext';
import { listOpportunities } from '../pipeline/opportunitiesApi';
import { getTaskSummary, listTasks } from '../tasks/tasksApi';
import type { ListResult, Opportunity, Task, TaskSummary } from '@custotal/contracts/domain';

export default function DashboardPage() {
  const { user } = useSession();
  const { stageById, accountName } = useMeta();
  const { data: oppData, loading: oppLoading } = useQuery<ListResult<Opportunity>>(() =>
    listOpportunities(),
  );
  const { data: taskData } = useQuery<ListResult<Task>>(() => listTasks({ scope: 'mine' }));
  const { data: summary } = useQuery<TaskSummary>(getTaskSummary);

  const now = new Date();
  const monthKey = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;

  const opps = oppData?.items ?? [];
  const open = opps.filter((o) => stageById(o.stageId)?.classification === 'open');
  const openValue = open.reduce((s, o) => s + o.valueMinor, 0);
  const closingThisMonth = open.filter((o) => o.expectedCloseDate.startsWith(monthKey)).length;
  // Realised revenue: the deal's recorded close instant, not its forecast.
  const wonThisMonth = opps
    .filter(
      (o) =>
        stageById(o.stageId)?.classification === 'won' &&
        o.closedAt !== undefined &&
        monthKeyOf(o.closedAt) === monthKey,
    )
    .reduce((s, o) => s + o.valueMinor, 0);

  const followUps = (taskData?.items ?? [])
    .filter((t) => t.status === 'open')
    .sort((a, b) => (a.dueDate ?? '').localeCompare(b.dueDate ?? ''))
    .slice(0, 5);

  const topDeals = [...open].sort((a, b) => b.valueMinor - a.valueMinor).slice(0, 5);

  const kpis = [
    {
      label: 'Open pipeline',
      value: formatCurrency(openValue),
      sub: `${open.length} open deals`,
      accent: true,
    },
    {
      label: 'Closing this month',
      value: String(closingThisMonth),
      sub: 'deals expected to close',
    },
    { label: 'Tasks due today', value: String(summary?.dueToday ?? 0), sub: 'open follow-ups' },
    { label: 'Won this month', value: formatCurrency(wonThisMonth), sub: 'closed revenue' },
  ];

  const firstName = user?.name.split(' ')[0] ?? 'there';

  return (
    <div className="space-y-8 animate-fade-up">
      <PageHeader
        title={`${greeting()}, ${firstName}.`}
        subtitle={`Here's your pipeline at a glance for ${formatDate(todayISO())}.`}
      />

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {kpis.map((k, i) => (
          <div
            key={k.label}
            className={`plate p-5 animate-fade-up ${
              k.accent ? 'border-forest/25 bg-forest/4' : ''
            }`}
            style={{ animationDelay: `${i * 70}ms` }}
          >
            <p className="eyebrow">{k.label}</p>
            <p
              className={`mt-2 font-display text-30 font-semibold leading-none tracking-tight ${k.accent ? 'text-forest' : 'text-ink'}`}
            >
              {k.value}
            </p>
            <p className="mt-2 text-13 text-ink-muted">{k.sub}</p>
          </div>
        ))}
      </div>

      <div className="grid gap-6 lg:grid-cols-3">
        {/* `min-w-0` on each column: a grid item defaults to `min-width: auto`,
            so a row of nowrap text inside it (a deal name, a currency amount)
            sets a min-content width that widens the whole column past the
            viewport instead of letting the row's own truncation engage. */}
        <section className="plate min-w-0 lg:col-span-2">
          <div className="flex items-center justify-between border-b hairline px-5 py-4">
            <h2 className="flex items-center gap-2 font-display text-lg text-ink">
              <ColumnsIcon className="size-5 text-forest" /> Open pipeline
            </h2>
            <Link
              to="/pipeline"
              // A 20px text link is under the WCAG 2.5.8 target minimum and
              // awkward to hit with a thumb; the negative margin keeps the
              // header's visual height while the link itself grows.
              className="tap-target -my-2 flex items-center gap-1 py-2 text-sm text-forest hover:underline"
            >
              View board <ChevronRightIcon className="size-4" />
            </Link>
          </div>
          {oppLoading ? (
            <LoadingBlock />
          ) : topDeals.length === 0 ? (
            // No action here on purpose: the panel header already offers
            // "View board", and a second button would compete with it.
            <EmptyState
              variant="inline"
              icon={<ColumnsIcon className="size-5" />}
              title="No open deals"
              description="A deal appears here as soon as it enters a stage that is still open."
            />
          ) : (
            <ul className="divide-y hairline">
              {topDeals.map((o) => (
                <li key={o.id}>
                  <Link
                    to={`/opportunities/${o.id}`}
                    className="flex items-center justify-between gap-4 px-5 py-3.5 transition-colors hover:bg-fill"
                  >
                    <div className="min-w-0">
                      <p className="truncate text-15 font-medium text-ink">{o.name}</p>
                      <p className="truncate text-13 text-ink-faint">{accountName(o.accountId)}</p>
                    </div>
                    <div className="flex shrink-0 items-center gap-4">
                      {/* A long stage name would otherwise squeeze the deal name
                          to nothing on a phone; the stage is visible on the row
                          itself once there is room for it. */}
                      <Badge tone="forest" className="hidden shrink-0 sm:inline-flex">
                        {stageById(o.stageId)?.name}
                      </Badge>
                      <span className="w-24 text-right text-15 font-medium text-ink">
                        {formatCurrency(o.valueMinor, o.currency)}
                      </span>
                      <span className="hidden w-24 text-right text-13 text-ink-faint sm:block">
                        {formatDate(o.expectedCloseDate)}
                      </span>
                    </div>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="plate min-w-0">
          <div className="flex items-center justify-between border-b hairline px-5 py-4">
            <h2 className="flex items-center gap-2 font-display text-lg text-ink">
              <ClockIcon className="size-5 text-forest" /> Follow-ups
            </h2>
            <Link
              to="/tasks"
              className="tap-target -my-2 flex items-center gap-1 py-2 text-sm text-forest hover:underline"
            >
              All tasks <ChevronRightIcon className="size-4" />
            </Link>
          </div>
          {followUps.length === 0 ? (
            // A clear inbox is a good outcome, so it gets the all-clear tone
            // rather than the same "nothing here" treatment as missing data.
            <EmptyState
              variant="inline"
              tone="clear"
              icon={<CheckCircleIcon className="size-5" />}
              title="You're all caught up"
              description="No open follow-ups are assigned to you."
            />
          ) : (
            <ul className="divide-y hairline">
              {followUps.map((t) => {
                const overdue = isOverdue(t.dueDate);
                return (
                  <li key={t.id}>
                    <Link
                      to="/tasks"
                      className="flex items-center gap-3 px-5 py-3 transition-colors hover:bg-fill"
                    >
                      <span
                        className={`size-2 shrink-0 rounded-full ${overdue ? 'bg-danger' : 'bg-warn'}`}
                      />
                      <span className="min-w-0 flex-1 truncate text-sm text-ink">{t.title}</span>
                      <span
                        className={`shrink-0 text-13 ${overdue ? 'font-medium text-danger' : 'text-ink-faint'}`}
                      >
                        {t.dueDate ? formatDate(t.dueDate) : '—'}
                      </span>
                    </Link>
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      </div>
    </div>
  );
}
