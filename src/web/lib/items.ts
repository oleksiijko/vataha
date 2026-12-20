import type { ItemsPage } from "@shared/contracts";
import { foldItemFrame, type ItemsView, mergeNewestPage, mergeOlderPage } from "@shared/item-state";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useRef, useState } from "react";
import { readAgain } from "./data";
import { subscribe, watchTask } from "./live";

export {
  foldItemFrame,
  type ItemsView,
  mergeNewestPage,
  mergeOlderPage,
  upsertItems,
} from "@shared/item-state";

const SEARCH_REFRESH_MS = 200;
const TASK_WATCH_WAIT_MS = 2_000;

export const taskItemsKey = (taskId: string) => ["items", "task", taskId] as const;

type SessionItemsOptions = {
  taskId: string;
  /** Loads the page before `before` (a seq), or the newest page. */
  fetchPage: (before: number | undefined, signal: AbortSignal) => Promise<ItemsPage>;
};

/** Pages task history while one task watch follows every current and future session. */
export function useSessionItems({ taskId, fetchPage }: SessionItemsOptions) {
  const queryClient = useQueryClient();
  const queryKey = taskItemsKey(taskId);
  const key = taskId;
  const keyRef = useRef(queryKey);
  keyRef.current = queryKey;
  const [watchedTask, setWatchedTask] = useState<string>();
  useEffect(() => {
    let released = false;
    // HTTP remains usable when live is unavailable. A late acknowledgement then refreshes
    // the snapshot once, closing the gap that the fallback could not cover.
    const timer = setTimeout(() => {
      released = true;
      setWatchedTask(taskId);
    }, TASK_WATCH_WAIT_MS);
    const stop = watchTask(taskId, () => {
      clearTimeout(timer);
      if (released) void readAgain(queryClient, { queryKey: keyRef.current, exact: true });
      released = true;
      setWatchedTask(taskId);
    });
    return () => {
      clearTimeout(timer);
      stop();
    };
  }, [taskId, queryClient]);
  // Live cache writes clear Query's error and count as data updates. Only an HTTP
  // response can establish that this mount has caught up with the conversation.
  const [tailFetch, setTailFetch] = useState<{ key: string; loaded: boolean; error: unknown }>();
  const query = useQuery({
    queryKey,
    enabled: watchedTask === taskId,
    // A watch acknowledgement enables an already mounted query; refetchOnMount alone
    // does not refresh cached history when the chat was closed during new output.
    staleTime: 0,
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

  useEffect(() => {
    let searchRefresh: ReturnType<typeof setTimeout> | undefined;
    const unsubscribe = subscribe((frame, ownerTaskId) => {
      const sessionId =
        frame.t === "item.upsert"
          ? frame.item.sessionId
          : frame.t === "item.delta"
            ? frame.sessionId
            : null;
      if (!sessionId || ownerTaskId !== taskId) return;
      const [kind, owner, searchTaskId] = keyRef.current;
      if (kind === "items" && owner === "task" && !searchRefresh) {
        // Coalesce streamed deltas without postponing refresh until the stream stops.
        searchRefresh = setTimeout(() => {
          searchRefresh = undefined;
          void readAgain(queryClient, {
            predicate: (query) =>
              (query.queryKey[0] === "task-search" ||
                query.queryKey[0] === "task-search-context") &&
              query.queryKey[1] === searchTaskId,
          });
        }, SEARCH_REFRESH_MS);
      }
      queryClient.setQueryData<ItemsView>(keyRef.current, (current) =>
        foldItemFrame(current ?? { items: [], hasMore: false }, frame),
      );
    });
    return () => {
      unsubscribe();
      clearTimeout(searchRefresh);
    };
  }, [taskId, queryClient]);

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
    isLoading: query.isLoading || watchedTask !== taskId,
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
