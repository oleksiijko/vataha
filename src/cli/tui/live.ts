import {
  type ClientFrame,
  type FlowRun,
  flowRunListSchema,
  type ItemsPage,
  itemsPageSchema,
  type State,
  serverFrameSchema,
  stateSchema,
  WS_UNAUTHORIZED,
} from "@shared/contracts";
import { newId } from "@shared/ids";
import { foldItemFrame, mergeNewestPage, mergeOlderPage, upsertItems } from "@shared/item-state";
import { applyFrameRemembering, StateLoader } from "@shared/live-state";
import type { ApiClient } from "../client";

interface Snapshot {
  state: State | null;
  taskId: string | null;
  items: ItemsPage;
  run: FlowRun | null;
  loading: boolean;
  loaded: boolean;
  connection: string;
  error: string | null;
}

export function createTuiLive(api: ApiClient, port: number, token: string) {
  let snapshot: Snapshot = {
    state: null,
    taskId: null,
    items: { items: [], hasMore: false },
    run: null,
    loading: false,
    loaded: false,
    connection: "Connecting",
    error: null,
  };
  const listeners = new Set<() => void>();
  const apply = applyFrameRemembering(new Set());
  const loader = new StateLoader(apply);
  let socket: WebSocket | null = null;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let fallback: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;
  let watchId = newId();
  let generation = 0;
  let stateRequest = 0;
  let detailRequest = 0;
  let failures = 0;
  let loadingItems = new Set<string>();

  function update(patch: Partial<Snapshot>) {
    if (stopped) return;
    snapshot = { ...snapshot, ...patch };
    for (const listener of listeners) listener();
  }
  function fail(error: unknown) {
    update({ error: error instanceof Error ? error.message : String(error) });
  }
  function send(frame: ClientFrame) {
    if (socket?.readyState === WebSocket.OPEN && snapshot.connection === "Live")
      socket.send(JSON.stringify(frame));
  }
  async function refresh() {
    const request = ++stateRequest;
    try {
      const state = await loader.load(() => api("GET", "/api/state", stateSchema));
      if (request === stateRequest) update({ state });
    } catch (error) {
      fail(error);
    }
  }
  async function details(older = false) {
    const taskId = snapshot.taskId;
    if (!taskId) return;
    const selected = generation;
    const request = ++detailRequest;
    const before = older ? snapshot.items.items[0]?.seq : undefined;
    const changedItems = new Set<string>();
    loadingItems = changedItems;
    update({ loading: true, loaded: false });
    try {
      const page = await api(
        "GET",
        `/api/tasks/${encodeURIComponent(taskId)}/items?limit=100${before === undefined ? "" : `&before=${before}`}`,
        itemsPageSchema,
      );
      if (selected !== generation || request !== detailRequest) return;
      const merged = older
        ? mergeOlderPage(snapshot.items, page)
        : mergeNewestPage(snapshot.items, page);
      // An HTTP page may precede an answer/upsert received while it was in flight.
      merged.items = upsertItems(
        merged.items,
        snapshot.items.items.filter((item) => changedItems.has(item.id)),
      );
      update({ items: merged, loaded: true });
      if (snapshot.state?.tasks.find((task) => task.id === taskId)?.kind === "flow") {
        const { runs } = await api(
          "GET",
          `/api/flow-runs?taskId=${encodeURIComponent(taskId)}&limit=1`,
          flowRunListSchema,
        );
        if (selected !== generation || request !== detailRequest) return;
        const run = runs[0] ?? null;
        if (!snapshot.run || !run || snapshot.run.revision <= run.revision) update({ run });
      }
    } catch (error) {
      if (selected === generation) fail(error);
    } finally {
      if (selected === generation && request === detailRequest) update({ loading: false });
    }
  }
  function select(taskId: string | null) {
    if (snapshot.taskId === taskId) return;
    if (snapshot.taskId) send({ t: "unwatch.task", taskId: snapshot.taskId });
    generation++;
    watchId = newId();
    update({
      taskId,
      items: { items: [], hasMore: false },
      run: null,
      loading: !!taskId,
      loaded: false,
    });
    clearTimeout(fallback);
    if (!taskId) return;
    send({ t: "watch.task", taskId, watchId });
    fallback = setTimeout(() => {
      void details();
    }, 2_000);
  }
  function connect() {
    if (stopped) return;
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
    socket = ws;
    ws.onopen = () => ws.send(JSON.stringify({ t: "auth", token } satisfies ClientFrame));
    ws.onmessage = (event) => {
      if (socket !== ws || stopped) return;
      try {
        const frame = serverFrameSchema.parse(JSON.parse(String(event.data)));
        if (frame.t === "ready") {
          failures = 0;
          update({ connection: "Live" });
          void refresh();
          if (snapshot.taskId) send({ t: "watch.task", taskId: snapshot.taskId, watchId });
        } else if (frame.t === "task.watched") {
          if (frame.watchId === watchId && frame.taskId === snapshot.taskId) {
            clearTimeout(fallback);
            void details();
          }
        } else if (frame.t === "error") fail(new Error(frame.error));
        else if (frame.t === "task.event") {
          if (frame.taskId === snapshot.taskId) {
            if (snapshot.loading && frame.event.t === "item.upsert")
              loadingItems.add(frame.event.item.id);
            if (snapshot.loading && frame.event.t === "item.delta")
              loadingItems.add(frame.event.itemId);
            update({ items: foldItemFrame(snapshot.items, frame.event) });
          }
        } else {
          loader.record(frame);
          if (snapshot.state) update({ state: apply(snapshot.state, frame) });
          if (
            frame.t === "flow_run.updated" &&
            frame.run.taskId === snapshot.taskId &&
            (!snapshot.run || frame.run.revision > snapshot.run.revision)
          )
            update({ run: frame.run });
        }
      } catch {
        fail(new Error("Unreadable live update. Press R to reload."));
      }
    };
    ws.onerror = () => update({ connection: "Connection failed; reconnecting" });
    ws.onclose = (event) => {
      if (stopped || socket !== ws) return;
      socket = null;
      if (event.code === WS_UNAUTHORIZED) {
        update({
          connection: "Unauthorized",
          error: "Authentication failed. Restart the TUI with the core’s data folder.",
        });
        return;
      }
      update({ connection: "Reconnecting" });
      retry = setTimeout(connect, Math.min(10_000, 500 * 2 ** failures++));
    };
  }
  return {
    getSnapshot: () => snapshot,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    start() {
      connect();
      void refresh();
    },
    close() {
      stopped = true;
      clearTimeout(retry);
      clearTimeout(fallback);
      socket?.close();
      listeners.clear();
    },
    select,
    refresh,
    details,
    fail,
    writeFailed(error: unknown) {
      fail(error);
      void refresh();
      void details();
    },
    clearError: () => update({ error: null }),
    applyTask: (task: State["tasks"][number]) => {
      if (snapshot.state) update({ state: apply(snapshot.state, { t: "task.updated", task }) });
    },
  };
}
export type TuiLive = ReturnType<typeof createTuiLive>;
