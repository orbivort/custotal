import { type ComponentType, useDeferredValue, useEffect, useState, type FormEvent } from 'react';
import { Link, useSearchParams } from 'react-router';
import { PageHeader } from '../../components/PageHeader';
import { Badge } from '../../components/ui/Badge';
import { EmptyState, ErrorBanner, LoadingBlock } from '../../components/ui/Feedback';
import { Input } from '../../components/ui/Field';
import {
  BuildingIcon,
  CheckCircleIcon,
  ChevronRightIcon,
  ClockIcon,
  ColumnsIcon,
  SearchIcon,
  UsersIcon,
} from '../../components/icons';
import { useQuery } from '../../lib/hooks';
import { useMeta } from '../meta/MetaContext';
import { searchAll } from './searchApi';
import type { SearchResults } from '@custotal/contracts/domain';

interface ResultRow {
  id: string;
  title: string;
  line: string;
  to: string;
}

interface ResultSection {
  key: string;
  label: string;
  icon: ComponentType<{ className?: string }>;
  count: number;
  rows: ResultRow[];
}

export default function SearchPage() {
  const [params, setParams] = useSearchParams();
  const term = (params.get('q') ?? '').trim();
  const { accountName, stageById } = useMeta();

  // The page owns its own field. The header combobox is hidden below `sm`
  // (there is no room for it next to the shell controls on a phone), so a
  // query-string-only screen would leave a phone user with no way to refine a
  // search — the empty state used to point at a control that was not there.
  const [draft, setDraft] = useState(term);
  const deferredDraft = useDeferredValue(draft);

  // Live, debounced write into `?q=`. The query below keys on `term`, so the
  // page settles once typing stops — the same rhythm as the header combobox,
  // and no timer state to keep in sync. `replace` keeps one search out of the
  // back stack per keystroke.
  useEffect(() => {
    const next = deferredDraft.trim();
    if (next === term) return;
    setParams(next ? { q: next } : {}, { replace: true });
  }, [deferredDraft, term, setParams]);

  /** Enter applies immediately instead of waiting for the deferred value. */
  function submit(e: FormEvent) {
    e.preventDefault();
    const next = draft.trim();
    setParams(next ? { q: next } : {}, { replace: true });
  }

  // One character matches most of the workspace, so the gate is two — the same
  // threshold the header combobox uses.
  const active = term.length >= 2;

  const { data, loading, error } = useQuery<SearchResults | null>(
    () => (active ? searchAll(term, true) : Promise.resolve(null)),
    [term, active],
  );

  const sections: ResultSection[] = [];
  if (data) {
    sections.push({
      key: 'contacts',
      label: 'Contacts',
      icon: UsersIcon,
      count: data.counts.contacts,
      rows: data.contacts.map((c) => ({
        id: c.id,
        title: `${c.firstName} ${c.lastName}`,
        line: `${c.jobTitle ?? 'Contact'} · ${c.email ?? c.phone ?? 'no contact info'}`,
        to: `/contacts/${c.id}`,
      })),
    });
    sections.push({
      key: 'accounts',
      label: 'Accounts',
      icon: BuildingIcon,
      count: data.counts.accounts,
      rows: data.accounts.map((a) => ({
        id: a.id,
        title: a.name,
        line: a.industry ?? 'No industry',
        to: `/accounts/${a.id}`,
      })),
    });
    sections.push({
      key: 'deals',
      label: 'Deals',
      icon: ColumnsIcon,
      count: data.counts.opportunities,
      rows: data.opportunities.map((o) => ({
        id: o.id,
        title: o.name,
        line: `${accountName(o.accountId)} · ${stageById(o.stageId)?.name ?? 'Deal'}`,
        to: `/opportunities/${o.id}`,
      })),
    });
    sections.push({
      key: 'tasks',
      label: 'Tasks',
      icon: CheckCircleIcon,
      count: data.counts.tasks,
      rows: data.tasks.map((t) => ({
        id: t.id,
        title: t.title,
        line: t.dueDate ? `Due ${t.dueDate}` : 'Follow-up',
        to: '/tasks',
      })),
    });
    sections.push({
      key: 'interactions',
      label: 'Interactions',
      icon: ClockIcon,
      count: data.counts.interactions,
      rows: data.interactions.map((i) => ({
        id: i.id,
        title: `${i.type}${i.direction ? ` · ${i.direction}` : ''}`,
        line: i.summary.length > 140 ? `${i.summary.slice(0, 140)}…` : i.summary,
        to: `/contacts/${i.contactId}`,
      })),
    });
  }

  const resultCount = data
    ? data.counts.contacts +
      data.counts.accounts +
      data.counts.opportunities +
      data.counts.tasks +
      data.counts.interactions
    : 0;

  return (
    <div className="space-y-6 animate-fade-up">
      <PageHeader
        title={active ? `Results for “${term}”` : 'Search'}
        subtitle={
          !active
            ? 'Find contacts, accounts, deals, tasks, and interaction notes.'
            : data
              ? `${resultCount} match${resultCount === 1 ? '' : 'es'} across the workspace`
              : 'Searching…'
        }
      />

      {/* Same recipe as the header combobox, so the two read as one control in
          two places: leading icon, full-width field, native clear affordance. */}
      <form onSubmit={submit} role="search" className="relative w-full sm:max-w-md">
        <SearchIcon className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-ink-faint" />
        <Input
          type="search"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          placeholder="Search contacts, accounts, deals, tasks…"
          aria-label="Search the workspace"
          enterKeyHint="search"
          autoFocus
          className="pl-9"
        />
      </form>

      {!active ? (
        <EmptyState
          variant="panel"
          icon={<SearchIcon className="size-5" />}
          title="Type to search"
          description="Search by name, account, email, or a phrase from an interaction note."
        />
      ) : error ? (
        <ErrorBanner message={error} />
      ) : loading || !data ? (
        <LoadingBlock label="Searching…" />
      ) : resultCount === 0 ? (
        <EmptyState
          variant="panel"
          icon={<SearchIcon className="size-5" />}
          title="No results found"
          description={`Nothing matched “${term}”. Try a name, account, email, or a phrase from an interaction note.`}
        />
      ) : (
        // Two columns once the page has width for them: five result groups
        // stacked in a 1600px column made a single very long page of rows that
        // each carried one short line and a chevron 1400px away from it.
        <div className="grid gap-8 2xl:grid-cols-2 2xl:items-start">
          {sections
            .filter((section) => section.count > 0)
            .map((section) => {
              const Icon = section.icon;
              return (
                <section key={section.key}>
                  <div className="mb-2 flex items-center gap-2">
                    <Icon className="size-4 text-forest" />
                    <h2 className="font-display text-lg text-ink">{section.label}</h2>
                    <Badge tone="neutral">{section.count}</Badge>
                  </div>
                  <div className="overflow-hidden plate">
                    <ul className="divide-y hairline">
                      {section.rows.map((row) => (
                        <li key={row.id}>
                          <Link
                            to={row.to}
                            className="group flex items-center justify-between gap-3 px-5 py-3 transition-colors hover:bg-fill"
                          >
                            <span className="min-w-0">
                              <span className="block truncate text-15 font-medium text-ink group-hover:text-forest">
                                {row.title}
                              </span>
                              <span className="block truncate text-13 text-ink-faint">
                                {row.line}
                              </span>
                            </span>
                            <ChevronRightIcon className="size-4 shrink-0 text-ink-faint" />
                          </Link>
                        </li>
                      ))}
                    </ul>
                  </div>
                </section>
              );
            })}
        </div>
      )}

      <p className="flex items-center gap-2 text-13 text-ink-faint">
        <SearchIcon className="size-3.5" />
        Results respect your role&apos;s record-visibility rules.
      </p>
    </div>
  );
}
