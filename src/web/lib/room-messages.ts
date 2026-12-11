import type { RoomMessage, RoomMessagesPage } from "@shared/contracts";
import { type QueryClient, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useState } from "react";
import { api } from "./api";
import { subscribe } from "./live";

/** A room's messages as loaded so far: ascending by id; `hasMore` means older pages exist. */
export type MessagesView = { messages: RoomMessage[]; hasMore: boolean };

/** How many messages one page loads; older ones come a page at a time as the user scrolls up. */
export const ROOM_PAGE_SIZE = 50;

/** Upserts messages by id, keeping id order (ids are monotonic per core). */
export function upsertMessages(list: RoomMessage[], incoming: RoomMessage[]): RoomMessage[] {
  if (incoming.length === 0) return list;
  const byId = new Map(list.map((message) => [message.id, message]));
  for (const message of incoming) byId.set(message.id, message);
  return [...byId.values()].sort((a, b) => a.id - b.id);
}

/**
 * Merges a freshly fetched newest page into what is loaded (after a reconnect or a refetch).
 * When the page does not reach back to what is loaded there may be a gap, so it replaces it.
 */
export function mergeNewestPage(
  current: MessagesView | undefined,
  page: RoomMessagesPage,
): MessagesView {
  if (!current || current.messages.length === 0) return page;
  const newestLoaded = current.messages.at(-1)?.id ?? 0;
  const oldestFetched = page.messages[0]?.id ?? Number.POSITIVE_INFINITY;
  if (page.hasMore && oldestFetched > newestLoaded) return page;
  return { messages: upsertMessages(current.messages, page.messages), hasMore: current.hasMore };
}

/** Prepends an older page. */
export function mergeOlderPage(current: MessagesView, page: RoomMessagesPage): MessagesView {
  return { messages: upsertMessages(current.messages, page.messages), hasMore: page.hasMore };
}

const messagesKey = (roomId: string | undefined, limit: number) =>
  ["room-messages", roomId, limit] as const;

/**
 * Collects this room's `room.message` frames while `load` runs and folds them in after: a
 * message posted after the core built its answer would otherwise be missing until the
 * next frame.
 */
async function loadCatchingUp(
  roomId: string,
  load: () => Promise<MessagesView>,
): Promise<MessagesView> {
  const missed: RoomMessage[] = [];
  const stop = subscribe((frame) => {
    if (frame.t === "room.message" && frame.message.roomId === roomId) missed.push(frame.message);
  });
  try {
    const view = await load();
    return { ...view, messages: upsertMessages(view.messages, missed) };
  } finally {
    stop();
  }
}

/** Appends this room's live messages to the cache entry under `key`, keeping the last `keep`. */
function useLiveMessages(roomId: string | undefined, key: readonly unknown[], keep?: number) {
  const queryClient = useQueryClient();
  const keyString = JSON.stringify(key);
  // biome-ignore lint/correctness/useExhaustiveDependencies: keyString stands for key
  useEffect(() => {
    if (!roomId) return;
    return subscribe((frame) => {
      if (frame.t !== "room.message" || frame.message.roomId !== roomId) return;
      queryClient.setQueryData<MessagesView>(key, (view) => {
        if (!view) return view;
        const messages = upsertMessages(view.messages, [frame.message]);
        return { ...view, messages: keep ? messages.slice(-keep) : messages };
      });
    });
  }, [roomId, keyString, keep, queryClient]);
}

/**
 * A room's messages, newest page first, kept current by `room.message` frames. `loadOlder`
 * prepends the page before the oldest loaded message. Switching rooms keeps the previous
 * messages on screen until the new ones arrive; a room seen before shows its cached
 * messages while its newest page is fetched again.
 */
export function useRoomMessages(roomId: string | undefined) {
  const queryClient = useQueryClient();
  const key = messagesKey(roomId, ROOM_PAGE_SIZE);
  const query = useQuery({
    queryKey: key,
    enabled: roomId !== undefined,
    queryFn: ({ signal }) =>
      loadCatchingUp(roomId ?? "", async () =>
        mergeNewestPage(
          queryClient.getQueryData<MessagesView>(key),
          await api.rooms.messages(roomId ?? "", { limit: ROOM_PAGE_SIZE }, signal),
        ),
      ),
    placeholderData: (previous) => previous,
    // Frames reach a room only while it is on screen: entering it always fetches the newest
    // page and merges it into what is cached.
    refetchOnMount: "always",
  });
  useLiveMessages(roomId, key);

  const [loadingOlder, setLoadingOlder] = useState(false);
  const [olderError, setOlderError] = useState<unknown>(null);
  const keyString = JSON.stringify(key);
  // biome-ignore lint/correctness/useExhaustiveDependencies: keyString stands for key
  const loadOlder = useCallback(async () => {
    const current = queryClient.getQueryData<MessagesView>(key);
    const oldest = current?.messages[0];
    if (!roomId || !current?.hasMore || !oldest || loadingOlder) return;
    setLoadingOlder(true);
    try {
      const page = await api.rooms.messages(roomId, {
        before: oldest.id,
        limit: ROOM_PAGE_SIZE,
      });
      queryClient.setQueryData<MessagesView>(key, (latest) =>
        latest ? mergeOlderPage(latest, page) : latest,
      );
      setOlderError(null);
    } catch (error) {
      setOlderError(error);
    } finally {
      setLoadingOlder(false);
    }
  }, [roomId, keyString, loadingOlder, queryClient]);

  return {
    /** Shown messages; the previous room's while a newly opened one loads. */
    messages: query.data?.messages ?? [],
    hasMore: query.data?.hasMore ?? false,
    /** True only on a first load with nothing to show. */
    isLoading: query.isLoading,
    /** True while the shown messages belong to the previously opened room. */
    isStale: query.isPlaceholderData,
    error: query.error,
    refetch: query.refetch,
    loadOlder,
    loadingOlder,
    olderError,
  };
}

/** A room's newest message (for the rooms list), kept current by live frames. */
export function useLatestRoomMessage(roomId: string) {
  const key = messagesKey(roomId, 1);
  const query = useQuery({
    queryKey: key,
    queryFn: ({ signal }) =>
      loadCatchingUp(roomId, () => api.rooms.messages(roomId, { limit: 1 }, signal)),
    // As for the room itself: frames missed while the list was not shown.
    refetchOnMount: "always",
  });
  useLiveMessages(roomId, key, 1);
  return { ...query, message: query.data?.messages.at(-1) ?? null };
}

/** Puts a message the user just posted on screen before its live frame arrives. */
export function rememberMessage(client: QueryClient, message: RoomMessage): void {
  for (const limit of [ROOM_PAGE_SIZE, 1]) {
    client.setQueryData<MessagesView>(messagesKey(message.roomId, limit), (view) => {
      if (!view) return view;
      const messages = upsertMessages(view.messages, [message]);
      return { ...view, messages: limit === 1 ? messages.slice(-1) : messages };
    });
  }
}
