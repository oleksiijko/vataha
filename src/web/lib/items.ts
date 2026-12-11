import type { BusEventFrame, Item, ItemsPage } from "@shared/contracts";
import {
  hashKey,
  type QueryKey,
  replaceEqualDeep,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { readAgain } from "./data";
import { subscribe, watch } from "./live";

/** A session's items as loaded so far: ascending by seq; `hasMore` means older pages exist. */
export type ItemsView = { items: Item[]; hasMore: boolean };

const SEARCH_REFRESH_MS = 200;

const bySeq = (a: Item, b: Item) => a.seq - b.seq || a.createdAt - b.createdAt;

/** Upserts items by id, keeping seq order. */
export function upsertItems(items: Item[], incoming: Item[]): Item[] {
  if (incoming.length === 0) return items;
  const byId = new Map(items.map((item) => [item.id, item]));
  for (const item of incoming) byId.set(item.id, replaceEqualDeep(byId.get(item.id), item));
  return [...byId.values()].sort(bySeq);
}

/**
 * Folds one live frame into the view. `item.delta` appends text to an agent message or
 * thought and stamps it as just active; a delta for an item not loaded yet is dropped (its
 * upsert always comes first).
 */
export function foldItemFrame(view: ItemsView, frame: BusEventFrame): ItemsView {
  if (frame.t === "item.upsert") return { ...view, items: upsertItems(view.items, [frame.item]) };
  if (frame.t !== "item.delta") return view;
  const index = view.items.findIndex((item) => item.id === frame.itemId);
  const target = view.items[index];
  if (!target || (target.kind !== "agent_message" && target.kind !== "agent_thought")) return view;
  const items = view.items.slice();
  // The delta carries no time; it arrived now, so the item was active now.
  items[index] = { ...target, text: target.text + frame.delta, updatedAt: Date.now() };
  return { ...view, items };
}

/**
 * Merges a freshly fetched newest page into what is loaded (after a reconnect). When the
 * page does not reach back to what is loaded, there may be a gap, so the page replaces it.
 */
export function mergeNewestPage(current: ItemsView | undefined, page: ItemsPage): ItemsView {
  if (!current || current.items.length === 0) return page;
  const newestLoaded = current.items.at(-1)?.seq ?? -1;
  const oldestFetched = page.items[0]?.seq ?? Number.POSITIVE_INFINITY;
  if (page.hasMore && oldestFetched > newestLoaded + 1) return page;
  return {
    items: upsertItems(current.items, keepStreamedText(current.items, page.items)),
    hasMore: current.hasMore,
  };
}

/** A message still streaming may have had deltas folded in after the page was read. */
function keepStreamedText(current: Item[], incoming: Item[]): Item[] {
  const byId = new Map(current.map((item) => [item.id, item]));
  return incoming.map((item) => {
    const cached = byId.get(item.id);
    if (item.kind !== "agent_message" && item.kind !== "agent_thought") return item;
    if (cached?.kind !== item.kind) return item;
    const longer = cached.text.length > item.text.length && cached.text.startsWith(item.text);
    return longer ? { ...item, text: cached.text } : item;
  });
}

/** Prepends an older page. */
export function mergeOlderPage(current: ItemsView, page: ItemsPage): ItemsView {
  return { items: upsertItems(current.items, page.items), hasMore: page.hasMore };
}

type SessionItemsOptions = {
  /** Cache key, e.g. `["items", "task", taskId]`. */
  queryKey: QueryKey;
  /** Loads the page before `before` (a seq), or the newest page. */
  fetchPage: (before: number | undefined, signal: AbortSignal) => Promise<ItemsPage>;
  /** Sessions known up front (the setup chat). Sessions seen in loaded items are added. */
  sessionIds?: readonly string[];
  /**
   * While no session is known yet (a task that has not started), a change of this value
   * fetches the newest page again, e.g. the task's status.
   */
  refetchWhileNoSession?: unknown;
  enabled?: boolean;
};

/**
 * Pages a session's items and keeps them current: watches each session over the live
 * socket and folds `item.upsert` / `item.delta` frames in. Switching to another key keeps
 * showing the previous items until the new ones arrive, so the screen never blanks.
 */
export function useSessionItems({
  queryKey,
  fetchPage,
  sessionIds = [],
  refetchWhileNoSession,
  enabled = true,
}: SessionItemsOptions) {
  const queryClient = useQueryClient();
  const key = hashKey(queryKey);
  // Live cache writes clear Query's error and count as data updates. Only an HTTP
  // response can establish that this mount has caught up with the conversation.
  const [tailFetch, setTailFetch] = useState<{ key: string; loaded: boolean; error: unknown }>();
  const query = useQuery({
    queryKey,
    enabled,
    // Items already share by id. Query's positional sharing clones shifted rows on prepend.
    structuralSharing: false,
    queryFn: async ({ signal }) => {
      setTailFetch({ key, loaded: false, error: null });
      try {
        const page = await fetchPage(undefined, signal);
        signal.throwIfAborted();
        setTailFetch({ key, loaded: true, error: null });
        // The cache as it is now: frames folded in while the page loaded must stay.
        return mergeNewestPage(queryClient.getQueryData<ItemsView>(queryKey), page);
      } catch (error) {
        if (!signal.aborted) setTailFetch({ key, loaded: false, error });
        throw error;
      }
    },
    placeholderData: (previous) => previous,
    // A closed chat watches no session; even a cached empty chat may now have requests.
    refetchOnMount: "always",
  });

  const view = query.isPlaceholderData ? undefined : query.data;
  const watchedKey = useMemo(() => {
    const ids = new Set(sessionIds);
    for (const item of view?.items ?? []) ids.add(item.sessionId);
    return [...ids].sort().join(",");
  }, [sessionIds, view]);

  // Watch every known session; fold its frames into this cache entry.
  const keyRef = useRef(queryKey);
  keyRef.current = queryKey;
  useEffect(() => {
    if (!enabled || watchedKey === "") return;
    const ids = new Set(watchedKey.split(","));
    const unwatch = [...ids].map((sessionId) => watch(sessionId));
    // Items written between the page fetch and the watch never arrive as frames: fetch the
    // newest page once more now that they flow.
    void readAgain(queryClient, { queryKey: keyRef.current, exact: true });
    let searchRefresh: ReturnType<typeof setTimeout> | undefined;
    const unsubscribe = subscribe((frame) => {
      const sessionId =
        frame.t === "item.upsert"
          ? frame.item.sessionId
          : frame.t === "item.delta"
            ? frame.sessionId
            : null;
      if (!sessionId || !ids.has(sessionId)) return;
      const [kind, owner, taskId] = keyRef.current;
      if (kind === "items" && owner === "task" && !searchRefresh) {
        // Coalesce streamed deltas without postponing refresh until the stream stops.
        searchRefresh = setTimeout(() => {
          searchRefresh = undefined;
          void readAgain(queryClient, {
            predicate: (query) =>
              (query.queryKey[0] === "task-search" ||
                query.queryKey[0] === "task-search-context") &&
              query.queryKey[1] === taskId,
          });
        }, SEARCH_REFRESH_MS);
      }
      queryClient.setQueryData<ItemsView>(keyRef.current, (current) =>
        current ? foldItemFrame(current, frame) : current,
      );
    });
    return () => {
      unsubscribe();
      clearTimeout(searchRefresh);
      for (const stop of unwatch) stop();
    };
  }, [enabled, watchedKey, queryClient]);

  // Before the first session exists there is nothing to watch; fetch again on change.
  const noSession = watchedKey === "";
  const firstRun = useRef(true);
  // biome-ignore lint/correctness/useExhaustiveDependencies: refetchWhileNoSession is the trigger, read by no line inside
  useEffect(() => {
    if (firstRun.current) {
      firstRun.current = false;
      return;
    }
    if (noSession && enabled)
      void readAgain(queryClient, { queryKey: keyRef.current, exact: true });
  }, [refetchWhileNoSession, noSession, enabled, queryClient]);

  const [loadingOlder, setLoadingOlder] = useState(false);
  const [olderError, setOlderError] = useState<unknown>(null);
  /** Loads the page before the oldest loaded item; a failure lands in `olderError`. */
  const loadOlder = useCallback(async () => {
    const current = queryClient.getQueryData<ItemsView>(keyRef.current);
    const oldest = current?.items[0];
    if (!current?.hasMore || !oldest || loadingOlder) return;
    setLoadingOlder(true);
    try {
      const page = await fetchPage(oldest.seq, new AbortController().signal);
      queryClient.setQueryData<ItemsView>(keyRef.current, (latest) =>
        latest ? mergeOlderPage(latest, page) : latest,
      );
      setOlderError(null);
    } catch (error) {
      setOlderError(error);
    } finally {
      setLoadingOlder(false);
    }
  }, [fetchPage, loadingOlder, queryClient]);

  return {
    /** Shown items; the previous key's while the new ones load. */
    items: query.data?.items ?? [],
    hasMore: query.data?.hasMore ?? false,
    /** True while the shown items are still the previous key's. */
    isPlaceholder: query.isPlaceholderData,
    /** True only on a first load with nothing to show. */
    isLoading: query.isLoading,
    /** The current mount has successfully fetched its tail, including changes made away. */
    hasLoaded: tailFetch?.key === key && tailFetch.loaded && !query.isFetching,
    error: (tailFetch?.key === key ? tailFetch.error : null) ?? query.error,
    loadOlder,
    loadingOlder,
    olderError,
    /** Reads the newest page again, even while a first load is in flight. */
    refetch: () => readAgain(queryClient, { queryKey: keyRef.current, exact: true }),
  };
}
