import {
  useDeferredValue,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react';
import { useNavigate } from 'react-router';
import { useMeta } from '../features/meta/MetaContext';
import { searchAll } from '../features/search/searchApi';
import type { SearchResults } from '@custotal/contracts/domain';
import { cn } from '../lib/cn';
import { ChevronRightIcon, SearchIcon, XIcon } from './icons';

/**
 * One navigable result in the listbox.
 *
 * `id` is the DOM id the combobox points at with `aria-activedescendant`, and
 * `index` is the option's position in the flattened list — the value ArrowUp /
 * ArrowDown move through and `aria-selected` compares against. Both are derived
 * from the payload's group order, so the keyboard order matches reading order.
 */
interface SearchOption {
  id: string;
  index: number;
  primary: string;
  secondary?: string;
  path: string;
}

interface SearchGroup {
  label: string;
  options: SearchOption[];
}

/**
 * Flatten the grouped payload into the single ordered option list a combobox
 * requires. Empty groups are dropped before indexes are assigned, so a payload
 * with no accounts cannot leave a gap in the ArrowDown sequence.
 */
function buildGroups(results: SearchResults, accountName: (id?: string) => string): SearchGroup[] {
  const rows: { label: string; items: Omit<SearchOption, 'id' | 'index'>[] }[] = [
    {
      label: 'Contacts',
      items: results.contacts.map((c) => ({
        primary: `${c.firstName} ${c.lastName}`,
        secondary: c.jobTitle ?? 'Contact',
        path: `/contacts/${c.id}`,
      })),
    },
    {
      label: 'Accounts',
      items: results.accounts.map((a) => ({ primary: a.name, path: `/accounts/${a.id}` })),
    },
    {
      label: 'Deals',
      items: results.opportunities.map((o) => ({
        primary: o.name,
        secondary: accountName(o.accountId),
        path: `/opportunities/${o.id}`,
      })),
    },
    {
      label: 'Tasks',
      items: results.tasks.map((t) => ({ primary: t.title, path: '/tasks' })),
    },
    {
      label: 'Interactions',
      items: results.interactions.map((i) => ({
        primary: i.summary,
        path: `/contacts/${i.contactId}`,
      })),
    },
  ];

  let cursor = 0;
  return rows
    .filter((row) => row.items.length > 0)
    .map((row) => ({
      label: row.label,
      options: row.items.map((item) => ({
        ...item,
        id: `search-option-${cursor}`,
        index: cursor++,
      })),
    }));
}

export function SearchBox() {
  const [q, setQ] = useState('');
  const [results, setResults] = useState<SearchResults | null>(null);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const navigate = useNavigate();
  const boxRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const { accountName } = useMeta();

  // React 19 debounce: re-runs once typing settles instead of on a timer.
  const deferredQ = useDeferredValue(q);

  useEffect(() => {
    const term = deferredQ.trim();
    // Results from a previous long-enough term stay in state but are never
    // rendered while the live query is short (the dropdown is gated on
    // `q.trim().length >= 2` in the JSX below).
    if (term.length < 2) return;
    // Abort anything in flight when the term changes so a slow stale response
    // can never overwrite a newer one (out-of-order responses).
    const controller = new AbortController();
    searchAll(term)
      .then((r) => {
        if (!controller.signal.aborted) setResults(r);
      })
      .catch(() => {
        if (!controller.signal.aborted) setResults(null);
      });
    return () => controller.abort();
  }, [deferredQ]);

  useEffect(() => {
    const onClick = (e: MouseEvent) => {
      if (boxRef.current && !boxRef.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', onClick);
    return () => document.removeEventListener('mousedown', onClick);
  }, []);

  const groups = results ? buildGroups(results, accountName) : [];
  const options = groups.flatMap((group) => group.options);
  const listOpen = open && q.trim().length >= 2;
  const activeOption = active >= 0 && active < options.length ? options[active] : undefined;

  // Keep the keyboard-selected row inside the scrolling list. The effect keys
  // on the index rather than the option object, which is rebuilt on every
  // render and would otherwise re-run this on each keystroke.
  useEffect(() => {
    if (active < 0) return;
    // `scrollIntoView` is absent in jsdom, so the call is optional rather than
    // assumed: the highlight must survive an environment that cannot scroll.
    document.getElementById(`search-option-${active}`)?.scrollIntoView?.({ block: 'nearest' });
  }, [active]);

  function go(path: string) {
    setOpen(false);
    setQ('');
    setResults(null);
    setActive(-1);
    navigate(path);
  }

  function clear() {
    setQ('');
    setResults(null);
    setActive(-1);
    setOpen(false);
    inputRef.current?.focus();
  }

  /**
   * Combobox keyboard model: the input keeps focus for the whole interaction
   * and the highlighted option is expressed through `aria-activedescendant`.
   * Without this, the listbox below is announced but unreachable.
   */
  function onKeyDown(e: ReactKeyboardEvent<HTMLInputElement>) {
    if (e.key === 'Escape') {
      if (!listOpen) return;
      e.preventDefault();
      setOpen(false);
      setActive(-1);
      return;
    }
    if (!listOpen || options.length === 0) return;

    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActive((i) => (i + 1 >= options.length ? 0 : i + 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActive((i) => (i <= 0 ? options.length - 1 : i - 1));
    } else if (e.key === 'Enter') {
      if (!activeOption) return;
      e.preventDefault();
      go(activeOption.path);
    }
  }

  return (
    <div ref={boxRef} className="relative w-full max-w-md">
      <div className="relative">
        <SearchIcon className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-ink-faint" />
        <input
          ref={inputRef}
          value={q}
          onChange={(e) => {
            setQ(e.target.value);
            setOpen(true);
            setActive(-1);
          }}
          onFocus={() => setOpen(true)}
          onKeyDown={onKeyDown}
          placeholder="Search customers, deals, tasks…"
          aria-label="Global search"
          role="combobox"
          aria-expanded={listOpen}
          aria-controls="global-search-results"
          aria-autocomplete="list"
          aria-activedescendant={activeOption?.id}
          className="w-full rounded-md border hairline bg-cream py-2 pl-9 pr-9 text-sm text-ink placeholder:text-ink-faint transition-colors touch:text-16 focus:border-line-strong focus-visible:outline-hidden focus-visible:field-ring"
        />
        {q ? (
          <button
            type="button"
            onClick={clear}
            aria-label="Clear search"
            className="absolute right-1.5 top-1/2 flex size-7 -translate-y-1/2 cursor-pointer items-center justify-center rounded-md text-ink-faint transition-colors hover:bg-fill hover:text-ink active:bg-fill-strong"
          >
            <XIcon className="size-3.5" />
          </button>
        ) : null}
      </div>

      {listOpen ? (
        <div
          id="global-search-results"
          className="absolute top-full z-30 mt-2 w-full overflow-hidden plate shadow-xl"
        >
          {options.length > 0 ? (
            <>
              {/* Only options live inside the listbox; the "view all" action is
                  a sibling, since a button is not an allowed listbox child. */}
              <div
                role="listbox"
                aria-label="Search results"
                className="max-h-104 overflow-auto p-1.5"
              >
                {groups.map((group) => (
                  <div key={group.label} role="group" aria-label={group.label}>
                    <div aria-hidden className="eyebrow px-3 pb-1 pt-2">
                      {group.label}
                    </div>
                    {group.options.map((option) => (
                      <div
                        key={option.id}
                        id={option.id}
                        role="option"
                        aria-selected={option.index === active}
                        onClick={() => go(option.path)}
                        onMouseEnter={() => setActive(option.index)}
                        className={cn(
                          'flex cursor-pointer items-center justify-between gap-2 rounded-md px-3 py-2 text-left text-sm text-ink',
                          option.index === active ? 'bg-fill' : 'hover:bg-fill',
                        )}
                      >
                        <span className="truncate">
                          {option.primary}
                          {option.secondary ? (
                            <span className="text-ink-faint"> · {option.secondary}</span>
                          ) : null}
                        </span>
                        <ChevronRightIcon className="size-3.5 shrink-0 text-ink-faint" />
                      </div>
                    ))}
                  </div>
                ))}
              </div>
              <button
                type="button"
                onClick={() => go(`/search?q=${encodeURIComponent(q.trim())}`)}
                className="flex w-full cursor-pointer items-center justify-between gap-2 border-t hairline bg-surface-tint px-4 py-2.5 text-left text-sm font-medium text-forest transition-colors hover:bg-fill active:bg-fill-strong"
              >
                <span className="truncate">View all results for “{q.trim()}”</span>
                <ChevronRightIcon className="size-4 shrink-0" />
              </button>
            </>
          ) : (
            <div role="status" className="px-4 py-3 text-sm text-ink-faint">
              {results ? `No results for “${q}”.` : 'Searching…'}
            </div>
          )}
        </div>
      ) : null}
    </div>
  );
}
