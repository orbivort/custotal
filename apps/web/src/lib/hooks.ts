import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type Dispatch,
  type SetStateAction,
} from 'react';

export interface QueryState<T> {
  data: T | null;
  /** True only while the *first* load has no data to show yet. */
  loading: boolean;
  /** True while any request for this query is in flight, incl. background refreshes. */
  isFetching: boolean;
  error: string | null;
  /** True when `error` is the generic fallback (the rejection was not an Error). */
  errorIsFallback: boolean;
  refetch: () => Promise<T>;
  /**
   * Patch the query's local data (optimistic updates, response patching)
   * without a network round-trip. Pass a value or an updater function.
   */
  setData: Dispatch<SetStateAction<T | null>>;
}

export interface QueryOptions {
  /**
   * Opt-in persistent cache key. Enables cross-mount reuse (stale-while-
   * revalidate: cached data renders immediately, then the effect refreshes)
   * and deduplication of concurrent identical requests.
   */
  cacheKey?: string;
}

interface CacheEntry {
  data: unknown;
}

/** Module-level cache: survives unmounts so revisiting a query is instant. */
const queryCache = new Map<string, CacheEntry>();

/** In-flight requests keyed by cacheKey, so concurrent consumers share one request. */
const inFlightQueries = new Map<string, Promise<unknown>>();

/**
 * Clears the module-level cache and any in-flight entries. Intended for tests:
 * cached data — and a never-settling request — would otherwise leak between
 * cases that share a cache key.
 */
export function resetQueryCache(): void {
  queryCache.clear();
  inFlightQueries.clear();
}

const GENERIC_ERROR_MESSAGE = 'Request failed';

/**
 * Normalizes a rejection into a display message plus whether it is the generic
 * fallback. Pages use `isFallback` to substitute a page-specific message when
 * the rejection was not an Error (so `error.message` carries no information).
 */
function normalizeError(e: unknown): { message: string; isFallback: boolean } {
  return e instanceof Error
    ? { message: e.message, isFallback: false }
    : { message: GENERIC_ERROR_MESSAGE, isFallback: true };
}

function isAbortError(e: unknown): boolean {
  return (
    (e instanceof DOMException && e.name === 'AbortError') ||
    (typeof e === 'object' && e !== null && (e as { name?: string }).name === 'AbortError')
  );
}

export function useQuery<T>(
  fetcher: (signal?: AbortSignal) => Promise<T>,
  deps: readonly unknown[] = [],
  options: QueryOptions = {},
): QueryState<T> {
  const { cacheKey } = options;

  // Seed from the persistent cache so a remount renders instantly, then the
  // effect below revalidates in the background (stale-while-revalidate).
  const [data, setData] = useState<T | null>(() => {
    if (cacheKey) {
      const hit = queryCache.get(cacheKey);
      if (hit) return hit.data as T;
    }
    return null;
  });
  const [loading, setLoading] = useState(data === null);
  const [isFetching, setIsFetching] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [errorIsFallback, setErrorIsFallback] = useState(false);

  // Keep the latest fetcher without invalidating callbacks. Assignments happen
  // in an effect — never during render — per the React Compiler ref rules.
  const fetcherRef = useRef(fetcher);
  useEffect(() => {
    fetcherRef.current = fetcher;
  });

  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    let active = true;
    let settled = false;

    let request: Promise<T>;
    if (cacheKey) {
      // Share one request across concurrent consumers of a cached query.
      const pending = inFlightQueries.get(cacheKey);
      if (pending) {
        request = pending as Promise<T>;
      } else {
        request = Promise.resolve(fetcherRef.current(signal))
          .then((d) => {
            queryCache.set(cacheKey, { data: d });
            inFlightQueries.delete(cacheKey);
            return d;
          })
          .catch((e: unknown) => {
            inFlightQueries.delete(cacheKey);
            throw e;
          });
        inFlightQueries.set(cacheKey, request);
      }
    } else {
      request = Promise.resolve(fetcherRef.current(signal));
    }

    request
      .then((d) => {
        if (active) setData(d);
      })
      .catch((e: unknown) => {
        // Aborted superseded requests are expected, not errors.
        if (active && !isAbortError(e) && !signal.aborted) {
          const normalized = normalizeError(e);
          setError(normalized.message);
          setErrorIsFallback(normalized.isFallback);
        }
      })
      .finally(() => {
        settled = true;
        if (active) {
          setIsFetching(false);
          setLoading(false);
        }
      });

    // Flag the fetch in a microtask: it still lands before the browser paints
    // (so busy states never flicker), but the effect body itself stays free of
    // synchronous setState (react-hooks/set-state-in-effect). Skipped when the
    // request already settled synchronously or the effect was superseded.
    queueMicrotask(() => {
      if (active && !settled) {
        setIsFetching(true);
        setError(null);
        setErrorIsFallback(false);
      }
    });

    return () => {
      active = false;
      // Cancel the network work for superseded/unmounted queries. Fetchers
      // that accept a signal forward it to `fetch`; the `active` flag guards
      // state either way.
      controller.abort();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- deps are the caller's query inputs
  }, deps);

  const refetch = useCallback((): Promise<T> => {
    setIsFetching(true);
    setError(null);
    setErrorIsFallback(false);
    return Promise.resolve(fetcherRef.current())
      .then((d) => {
        if (cacheKey) queryCache.set(cacheKey, { data: d });
        if (mountedRef.current) setData(d);
        return d;
      })
      .catch((e: unknown) => {
        if (mountedRef.current && !isAbortError(e)) {
          const normalized = normalizeError(e);
          setError(normalized.message);
          setErrorIsFallback(normalized.isFallback);
        }
        throw e;
      })
      .finally(() => {
        if (mountedRef.current) setIsFetching(false);
      });
  }, [cacheKey]);

  return { data, loading, isFetching, error, errorIsFallback, refetch, setData };
}

interface MediaQueryApi {
  matches: boolean;
  addEventListener: (type: 'change', listener: () => void) => void;
  removeEventListener: (type: 'change', listener: () => void) => void;
}

/** `matchMedia` is absent in jsdom and in any non-browser render. */
function mediaQueryList(query: string): MediaQueryApi | null {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return null;
  return window.matchMedia(query) as unknown as MediaQueryApi;
}

/**
 * Matches a CSS media query and re-renders when it flips.
 *
 * Used where a layout *branch* differs, not just its styling: a phone needs a
 * different element tree (rows instead of a table), and rendering both trees
 * with `hidden` would duplicate every row in the accessibility tree and in
 * text queries.
 *
 * The initial value is read during render, so the first paint is already
 * correct and the effect only has to subscribe. Query strings are constants in
 * this app, so the effect never has to resynchronise a changed query — which is
 * also why it does not set state on mount.
 */
export function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = useState(() => mediaQueryList(query)?.matches ?? false);

  useEffect(() => {
    const list = mediaQueryList(query);
    if (!list) return;
    const onChange = () => setMatches(list.matches);
    list.addEventListener('change', onChange);
    return () => list.removeEventListener('change', onChange);
  }, [query]);

  return matches;
}

export interface OverflowEdges {
  /** Content is hidden to the left: the scroller is away from its start. */
  start: boolean;
  /** Content is hidden to the right: there is more to scroll. */
  end: boolean;
}

/**
 * Tracks whether a horizontal scroller overflows, and at which edges.
 *
 * A sideways-scrolling board otherwise hides its last columns behind no cue at
 * all — a phone's swipe is discoverable because the next column peeks in, but a
 * desktop board just stops at the page gutter. Callers use `end` to draw an
 * edge fade and to decide whether the "more columns" affordance is honest.
 *
 * `deps` exists because a container does not resize when its *content* does:
 * toggling a filter can add or remove columns without changing the scroller's
 * box, and the ResizeObserver would never fire.
 *
 * Returns a tuple rather than `{ ref, edges }`: the compiler's ref rules treat
 * an object carrying a ref as ref-like, and reading a sibling property off it
 * during render is then indistinguishable from reading `.current`.
 *
 * The element is held in state through a callback ref rather than read from a
 * `useRef` object, because the container is often *conditionally* rendered: a
 * table that only exists in one view is attached after the effect that would
 * have measured it, and an effect keyed on the caller's data never runs again.
 * State makes the attachment itself the trigger.
 */
export function useHorizontalOverflow<T extends HTMLElement>(deps: readonly unknown[] = []) {
  const [el, setEl] = useState<T | null>(null);
  // A stable identity: React would otherwise detach and reattach the node on
  // every render, and each reattach is a state update.
  const ref = useCallback((node: T | null) => setEl(node), []);
  const [edges, setEdges] = useState<OverflowEdges>({ start: false, end: true });

  useEffect(() => {
    if (!el) return;

    const measure = () => {
      const max = el.scrollWidth - el.clientWidth;
      const next = { start: el.scrollLeft > 1, end: el.scrollLeft < max - 1 };
      setEdges((prev) => (prev.start === next.start && prev.end === next.end ? prev : next));
    };

    // Deferred for two reasons: the effect body must not set state synchronously
    // (react-hooks/set-state-in-effect), and the first measurement has to run
    // after the browser has laid the new container out.
    queueMicrotask(measure);
    el.addEventListener('scroll', measure, { passive: true });
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(measure) : null;
    observer?.observe(el);

    return () => {
      el.removeEventListener('scroll', measure);
      observer?.disconnect();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- deps are the caller's content inputs
  }, [el, ...deps]);

  return [ref, edges] as const;
}

export interface MutationResult<TArgs extends unknown[], TRes> {
  /** Invokes the mutation; re-throws so callers can chain `.then/.catch`. */
  run: (...args: TArgs) => Promise<TRes>;
  loading: boolean;
  /** Last failure message (null while idle or successful). */
  error: string | null;
  /**
   * The raw rejection behind `error`, for callers that need more than prose —
   * e.g. `toConflict()` reading the 409 snapshot. Null while idle or successful.
   */
  errorObject: unknown;
  /** True when `error` is the generic fallback (the rejection was not an Error). */
  errorIsFallback: boolean;
  /** Clears the error state. */
  reset: () => void;
}

/**
 * Standard wrapper for submissions/actions (POST/PATCH/DELETE). Exposes a
 * stable `run` (safe to close over in effects and handlers), a loading flag for
 * busy buttons/spinners, and an error message that pages can surface with the
 * shared Feedback/ErrorBanner component.
 */
export function useMutation<TRes, TArgs extends unknown[] = []>(
  fn: (...args: TArgs) => Promise<TRes>,
): MutationResult<TArgs, TRes> {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [errorObject, setErrorObject] = useState<unknown>(null);
  const [errorIsFallback, setErrorIsFallback] = useState(false);

  // Keep the latest fn without invalidating `run`, so `run` can be used as a
  // stable callback identity across renders. The assignment lives in an effect
  // (not during render) per the React Compiler ref rules.
  const fnRef = useRef(fn);
  useEffect(() => {
    fnRef.current = fn;
  });

  const run = useCallback(async (...args: TArgs): Promise<TRes> => {
    setLoading(true);
    setError(null);
    setErrorObject(null);
    setErrorIsFallback(false);
    try {
      return await fnRef.current(...args);
    } catch (e: unknown) {
      const normalized = normalizeError(e);
      setError(normalized.message);
      setErrorObject(e);
      setErrorIsFallback(normalized.isFallback);
      throw e;
    } finally {
      setLoading(false);
    }
  }, []);

  const reset = useCallback(() => {
    setError(null);
    setErrorObject(null);
    setErrorIsFallback(false);
  }, []);

  return { run, loading, error, errorObject, errorIsFallback, reset };
}
