import type {
  AdvisorDays,
  BusEventFrame,
  FlowRun,
  FlowRunView,
  LandingsPage,
  SetupView,
  State,
  Task,
} from "@shared/contracts";
import {
  onlineManager,
  type Query,
  QueryClient,
  type QueryFilters,
  useInfiniteQuery,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { ApiError, api } from "./api";
import { landingsKey, mergeLandings } from "./assembly-store";
import { getLiveStatus, subscribe, subscribeLiveStatus, watch } from "./live";
import { foldSetupFrame, mergeSetupView, SETUP_KEY } from "./setup-store";
import { applyFrameRemembering, mergeFlowRunView, StateLoader } from "./store";

/**
 * The client store: one TanStack Query cache. `["state"]` holds `GET /api/state` and live
 * frames are folded into it; `["flow-run", id]` holds run views; `useSessionItems` keeps
 * items under its own keys. Hooks below read slices with `select`, so a component only
 * re-renders when its slice changes.
 */
export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      // Live frames keep data fresh; a failed request is retried only when the core was unreachable.
      staleTime: Number.POSITIVE_INFINITY,
      retry: (failures, error) => error instanceof ApiError && error.status === 0 && failures < 3,
    },
  },
});

export const SETUP_PROPOSALS_KEY = ["setup-proposals"] as const;
export const STATE_KEY = ["state"] as const;
/** Every frame and action answer goes through here: a deleted task never comes back. */
const applyLive = applyFrameRemembering(new Set());
const loader = new StateLoader(applyLive);
const loadState = async ({ signal }: { signal: AbortSignal }) => {
  const state = await loader.load(() => api.state(signal));
  const cached = queryClient.getQueryData<State>(STATE_KEY);
  // Refresh membership is authoritative; matching assemblies keep the newest revision.
  const ids = new Set(state.assemblies.map((assembly) => assembly.taskId));
  return (cached?.assemblies ?? []).reduce(
    (next, assembly) =>
      ids.has(assembly.taskId) ? applyLive(next, { t: "assembly.updated", assembly }) : next,
    state,
  );
};

/**
 * Reads the matching queries again. A refetch asked for while a first load is in flight is
 * folded into that load, whose answer is what the core held when it was asked, before the
 * reason to read again; so a request in flight is cancelled and made anew.
 */
export async function readAgain(client: QueryClient, filters: QueryFilters = {}): Promise<void> {
  await client.cancelQueries(filters);
  await client.invalidateQueries(filters);
}

/** Reconcile a refused write without retrying it or discarding the caller's draft. */
export async function reloadAfterConflict(
  error: unknown,
  client: QueryClient,
  filters: QueryFilters,
): Promise<void> {
  if (error instanceof ApiError && error.status === 409) await readAgain(client, filters);
}

/** How long requests wait for the live connection before going out anyway. */
const LIVE_WAIT_MS = 2_000;

/**
 * Subscribes the cache to live frames. Frames reach the page only once the socket is ready,
 * and a change made before that is in no frame. So requests wait for the first `ready` (or
 * for the socket to fail, or `LIVE_WAIT_MS`) and go out once; each later `ready` reads
 * again what was read, or asked for, before it. Call once at startup, before the first
 * render; returns a function that undoes it.
 */
export function connectStore(client: QueryClient = queryClient): () => void {
  let setupSessionId: string | undefined;
  let unwatchSetup: (() => void) | undefined;
  const stopSetupWatch = client.getQueryCache().subscribe(() => {
    const next = client.getQueryData<SetupView>(SETUP_KEY)?.session?.id;
    if (next === setupSessionId) return;
    unwatchSetup?.();
    setupSessionId = next;
    unwatchSetup = next ? watch(next) : undefined;
    // Close the gap between the snapshot and subscribing to the new session.
    if (next) {
      void readAgain(client, { queryKey: SETUP_KEY });
      void readAgain(client, { queryKey: SETUP_PROPOSALS_KEY });
    }
  });
  const unsubscribe = subscribe((frame) => {
    client.setQueryData<SetupView>(SETUP_KEY, (view) =>
      view ? foldSetupFrame(view, frame) : view,
    );
    if (frame.t === "setup.changed") void readAgain(client, { queryKey: SETUP_KEY });
    if (
      frame.t === "setup.changed" ||
      (frame.t === "item.upsert" && frame.item.kind === "proposal")
    ) {
      void readAgain(client, { queryKey: SETUP_PROPOSALS_KEY });
    }
    const previous = client.getQueryData<State>(STATE_KEY);
    applyLocally(frame, client);
    if (frame.t === "task.removed") {
      void readAgain(client, { queryKey: ["notes"] });
    }
    if (frame.t === "notes.updated") {
      void readAgain(client, { queryKey: ["notes", frame.projectId] });
    }
    if (frame.t === "project.updated" || frame.t === "project.removed") {
      const projectId = frame.t === "project.updated" ? frame.project.id : frame.projectId;
      void readAgain(client, { queryKey: ["project-config", projectId] });
      void readAgain(client, { queryKey: ["project-rules", projectId] });
      void readAgain(client, { queryKey: ["config-reviews"] });
    }
    const oldTask =
      frame.t === "task.updated"
        ? previous?.tasks.find((task) => task.id === frame.task.id)
        : undefined;
    const taskHistoryChanged =
      frame.t === "task.updated" &&
      (oldTask?.status !== frame.task.status ||
        oldTask?.archivedAt !== frame.task.archivedAt ||
        oldTask?.agentId !== frame.task.agentId ||
        JSON.stringify(oldTask?.checks) !== JSON.stringify(frame.task.checks));
    if (
      taskHistoryChanged ||
      frame.t === "task.removed" ||
      frame.t === "agent.updated" ||
      frame.t === "agent.removed" ||
      frame.t === "project.updated" ||
      frame.t === "project.removed" ||
      frame.t === "engine.updated"
    ) {
      void readAgain(client, { queryKey: ["advisor"] });
    }
    if (frame.t === "flow_run.updated") {
      rememberFlowRun(frame.run, client);
      // A frame may arrive while the initial event read is in flight.
      void readAgain(client, { queryKey: ["flow-run", frame.run.id] });
      void client.invalidateQueries({ queryKey: ["flow-runs"] });
    }
  });

  // Keep the shell and shortcuts responsive. Only data waits for credentials,
  // then at most LIVE_WAIT_MS for the WebSocket.
  let held = getLiveStatus() === "connecting";
  const release = () => {
    if (!held) return;
    held = false;
    clearTimeout(timer);
    onlineManager.setOnline(true);
  };
  let timer = setTimeout(release, LIVE_WAIT_MS);
  if (held) onlineManager.setOnline(false);
  else clearTimeout(timer);

  let wasConnected = getLiveStatus() === "connected";
  const unsubscribeStatus = subscribeLiveStatus(() => {
    const status = getLiveStatus();
    if (held && (status === "authorizing" || status === "unauthorized")) {
      clearTimeout(timer);
      return;
    }
    if (held && status === "connecting") {
      timer = setTimeout(release, LIVE_WAIT_MS);
      return;
    }
    const connected = status === "connected";
    if (connected && !wasConnected) {
      // Everything not waiting to start was read, or asked for, before this ready.
      const before = new Set<Query>(
        client.getQueryCache().findAll({ predicate: (q) => q.state.fetchStatus !== "paused" }),
      );
      if (before.size > 0) void readAgain(client, { predicate: (q) => before.has(q) });
    }
    wasConnected = connected;
    release();
  });

  return () => {
    stopSetupWatch();
    unwatchSetup?.();
    unsubscribe();
    unsubscribeStatus();
    release();
  };
}

/**
 * Folds an action's answer into the cache right away, as the matching live frame would, so
 * the screen follows the action even while the socket is slow. The frame still arrives
 * and is a no-op then; an older copy never overwrites a newer one.
 */
export function rememberFlowRun(run: FlowRun, client: QueryClient = queryClient): void {
  client.setQueryData<FlowRunView>(["flow-run", run.id], (view) =>
    mergeFlowRunView(view, { run, events: [] }),
  );
}

export function applyLocally(frame: BusEventFrame, client: QueryClient = queryClient): void {
  loader.record(frame);
  if (frame.t === "flow_run.updated") {
    rememberFlowRun(frame.run, client);
    void client.invalidateQueries({ queryKey: ["flow-runs"] });
  }
  client.setQueryData<State>(STATE_KEY, (state) => (state ? applyLive(state, frame) : state));
  if (frame.t === "landing.updated") {
    client.setQueryData<LandingsPage>(landingsKey(frame.landing.assemblyId), (page) =>
      page ? { ...page, landings: mergeLandings(page.landings, [frame.landing]) } : page,
    );
  }
  if (frame.t === "assembly.updated") {
    void client.invalidateQueries({ queryKey: ["task", frame.assembly.taskId, "changes"] });
  }
  if (frame.t === "task.removed") {
    client.removeQueries({ queryKey: ["assembly", frame.taskId] });
    client.removeQueries({ queryKey: ["assembly-finish", frame.taskId] });
    client.removeQueries({ queryKey: landingsKey(frame.taskId) });
  }
}

function useAppState<T>(select: (state: State) => T) {
  return useQuery({ queryKey: STATE_KEY, queryFn: loadState, select });
}

const isOpen = (task: Task) => task.archivedAt === null;

/** The whole state query, for loading and error handling at the top of the app. */
export const useStateQuery = () => useAppState((state) => state);

/** Tasks that are not archived. */
export const useTasks = () => useAppState((s) => s.tasks.filter(isOpen));
/** Every task, archived ones included: room members and agents' history can be archived. */
export const useAllTasks = () => useAppState((s) => s.tasks);
export const useTask = (id: string | undefined) =>
  useAppState((s) => s.tasks.find((task) => task.id === id) ?? null);
export const useAgents = () => useAppState((s) => s.agents);
export const useAgent = (id: string | null | undefined) =>
  useAppState((s) => s.agents.find((agent) => agent.id === id) ?? null);
export const useProjects = () => useAppState((s) => s.projects);
export const useRooms = () => useAppState((s) => s.rooms);
export const useRoom = (id: string | undefined) =>
  useAppState((s) => s.rooms.find((room) => room.id === id) ?? null);
export const useFlows = () => useAppState((s) => s.flows);
export const useFlow = (id: string | undefined) =>
  useAppState((s) => s.flows.find((flow) => flow.id === id) ?? null);
export const useEngines = () => useAppState((s) => s.engines);

/** Connections are not in `/api/state` and have no frame; actions write their answers here. */
export const CONNECTIONS_KEY = ["connections"] as const;
/** No live frames carry connections, so the list is read again whenever a screen opens it. */
export const useConnections = () =>
  useQuery({
    queryKey: CONNECTIONS_KEY,
    queryFn: ({ signal }) => api.connections.list(signal),
    refetchOnMount: "always",
  });

/** `GET /api/settings`: the user-editable keys only. `api.settings.set` answers all of them. */
export const SETTINGS_KEY = ["settings"] as const;
export const useSettings = () =>
  useQuery({ queryKey: SETTINGS_KEY, queryFn: ({ signal }) => api.settings.get(signal) });

/** Home and the Inbox share one snapshot and one live subscription. */
export const useSetup = () =>
  useQuery({
    queryKey: SETUP_KEY,
    queryFn: async ({ signal }) => {
      const incoming = await api.setup.get(signal);
      return mergeSetupView(queryClient.getQueryData<SetupView>(SETUP_KEY), incoming);
    },
    staleTime: 0,
  });

/** Keep the session watch while fetching consent independently from chat pagination. */
export function useActiveSetupProposals() {
  useSetup();
  return useQuery({
    queryKey: SETUP_PROPOSALS_KEY,
    queryFn: ({ signal }) => api.setup.proposals(signal),
    staleTime: 0,
  });
}

/** The core's name and version. */
export const useHealth = () =>
  useQuery({ queryKey: ["health"], queryFn: ({ signal }) => api.health(signal) });

/** A flow run with its events; kept current by `flow_run.updated` frames. */
export function useFlowRun(id: string | undefined) {
  const client = useQueryClient();
  return useQuery({
    queryKey: ["flow-run", id],
    queryFn: async ({ signal }) => {
      const view = await api.flowRuns.get(id ?? "", signal);
      return mergeFlowRunView(client.getQueryData<FlowRunView>(["flow-run", id]), view);
    },
    enabled: id !== undefined,
    refetchOnMount: "always",
    placeholderData: (previous) => previous,
  });
}

export function useFlowRuns(flowId: string, limit = 20) {
  const client = useQueryClient();
  return useInfiniteQuery({
    queryKey: ["flow-runs", flowId, limit],
    initialPageParam: undefined as string | undefined,
    queryFn: async ({ pageParam, signal }) => {
      const page = await api.flowRuns.list({ flowId, before: pageParam, limit }, signal);
      return {
        ...page,
        runs: page.runs.map((run) => {
          const known = client.getQueryData<FlowRunView>(["flow-run", run.id])?.run;
          return known && known.revision > run.revision ? known : run;
        }),
      };
    },
    getNextPageParam: (page) => page.before ?? undefined,
    refetchOnMount: "always",
  });
}

/** These read disk or time-based state; live events supplement a fresh read on entry. */
export const useProjectConfig = (projectId: string) =>
  useQuery({
    queryKey: ["project-config", projectId],
    queryFn: ({ signal }) => api.config.get(projectId, signal),
    refetchOnMount: "always",
    staleTime: 0,
  });

export const useProjectRules = (projectId: string) =>
  useQuery({
    queryKey: ["project-rules", projectId],
    queryFn: ({ signal }) => api.config.rules(projectId, signal),
    refetchOnMount: "always",
  });

export const useConfigReviews = () =>
  useQuery({
    queryKey: ["config-reviews"],
    queryFn: ({ signal }) => api.config.reviews(signal),
    staleTime: 0,
    // The core has no file watcher. Looking here discovers changes made by a pull or an agent.
    refetchInterval: 30_000,
  });

export const useNotes = (projectId: string, query = "") =>
  useQuery({
    queryKey: ["notes", projectId, query],
    queryFn: ({ signal }) => api.notes.list(projectId, query, signal),
    staleTime: 0,
  });

export const useAdvisor = (projectId: string | undefined, days: AdvisorDays) =>
  useQuery({
    queryKey: ["advisor", "project", projectId, days],
    queryFn: ({ signal }) => api.advisor.view(projectId ?? "", days, signal),
    enabled: projectId !== undefined,
    staleTime: 60_000,
  });

export const useAgentRecords = () =>
  useQuery({
    queryKey: ["advisor", "agents"],
    queryFn: ({ signal }) => api.advisor.agents(signal),
    staleTime: 60_000,
  });
