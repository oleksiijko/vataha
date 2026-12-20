import type { Assembly, BusEventFrame, FlowRunView, State, Task } from "@shared/contracts";

/**
 * Applies one live frame to the app state. Pure, so it is unit-tested and also used to
 * replay frames that arrived while `GET /api/state` was in flight. Item and turn frames
 * belong to sessions and are handled by `useSessionItems`, not here.
 */
export function applyFrame(state: State, frame: BusEventFrame): State {
  return apply(state, frame, null);
}

/**
 * `applyFrame` that remembers, in `removedTasks`, the tasks it saw deleted: a late action
 * answer or frame for one is ignored (task ids are never reused).
 */
export function applyFrameRemembering(
  removedTasks: Set<string>,
): (state: State, frame: BusEventFrame) => State {
  return (state, frame) => apply(state, frame, removedTasks);
}

function apply(state: State, frame: BusEventFrame, removedTasks: Set<string> | null): State {
  switch (frame.t) {
    case "task.updated":
      if (removedTasks?.has(frame.task.id)) return state;
      return withList(state, "tasks", upsertTask(state.tasks, frame.task));
    case "task.git.updated": {
      const current = state.tasks.find((task) => task.id === frame.taskId);
      if (!current || removedTasks?.has(frame.taskId)) return state;
      return withList(
        state,
        "tasks",
        upsert(state.tasks, { ...current, git: frame.git, pullRequest: frame.pullRequest }),
      );
    }
    case "task.read": {
      const current = state.tasks.find((task) => task.id === frame.taskId);
      if (!current || current.readState.revision >= frame.readState.revision) return state;
      return withList(
        state,
        "tasks",
        upsert(state.tasks, { ...current, readState: frame.readState }),
      );
    }
    case "task.removed": {
      removedTasks?.add(frame.taskId);
      // An assembly goes with its card.
      const next = withList(state, "tasks", remove(state.tasks, frame.taskId));
      return withList(next, "assemblies", removeAssembly(state.assemblies, frame.taskId));
    }
    case "agent.updated":
      return withList(state, "agents", upsertNewer(state.agents, frame.agent));
    case "agent.removed":
      return withList(state, "agents", remove(state.agents, frame.agentId));
    case "flow.updated":
      return withList(state, "flows", upsertNewer(state.flows, frame.flow));
    case "flow.removed":
      return withList(state, "flows", remove(state.flows, frame.flowId));
    case "project.updated":
      return withList(state, "projects", upsert(state.projects, frame.project));
    case "project.removed":
      return withList(state, "projects", remove(state.projects, frame.projectId));
    case "room.updated":
      return withList(state, "rooms", upsertNewer(state.rooms, frame.room));
    case "room.removed":
      return withList(state, "rooms", remove(state.rooms, frame.roomId));
    case "engine.updated":
      return withList(
        state,
        "engines",
        upsert(state.engines, frame.engine, (current) => {
          if (current.revision !== frame.engine.revision)
            return current.revision < frame.engine.revision;
          // A delayed HTTP answer must not erase a completed live status/model check.
          return (
            (current.status?.checkedAt ?? 0) <= (frame.engine.status?.checkedAt ?? 0) &&
            (current.modelDiscovery?.checkedAt ?? 0) <=
              (frame.engine.modelDiscovery?.checkedAt ?? 0) &&
            (current.quota?.checkedAt ?? 0) <= (frame.engine.quota?.checkedAt ?? 0)
          );
        }),
      );
    case "engine.removed":
      return withList(state, "engines", remove(state.engines, frame.engineId));
    case "assembly.updated":
      if (removedTasks?.has(frame.assembly.taskId)) return state;
      return withList(state, "assemblies", upsertAssembly(state.assemblies, frame.assembly));
    case "room.message":
    case "flow_run.updated":
    case "landing.updated":
    case "notes.updated":
    case "saved.messages.updated":
    case "item.upsert":
    case "item.delta":
    case "turn.updated":
    case "setup.changed":
      return state;
  }
}

/** The state with one list replaced; the same object when the list did not change. */
function withList<K extends keyof State>(state: State, key: K, list: State[K]): State {
  return list === state[key] ? state : { ...state, [key]: list };
}

/** Replaces by id or appends. */
function upsert<T extends { id: string }>(
  list: T[],
  next: T,
  accept?: (current: T) => boolean,
): T[] {
  const index = list.findIndex((entry) => entry.id === next.id);
  if (index === -1) return [...list, next];
  const current = list[index];
  if (current && accept && !accept(current)) return list;
  const copy = list.slice();
  copy[index] = next;
  return copy;
}

/** Like `upsert`, but an older copy (a replayed frame) never overwrites a newer one. */
export function upsertNewer<
  T extends { id: string } & (
    | { updatedAt: number; revision?: number }
    | { revision: number; updatedAt?: number }
  ),
>(list: T[], next: T): T[] {
  const current = list.find((entry) => entry.id === next.id);
  if (
    current &&
    (current.revision !== undefined && next.revision !== undefined
      ? current.revision > next.revision
      : (current.updatedAt ?? 0) > (next.updatedAt ?? 0))
  )
    return list;
  return upsert(list, next);
}

/** Assemblies are keyed by their card's task id; an older copy never replaces a newer one. */
function upsertAssembly(list: Assembly[], next: Assembly): Assembly[] {
  const index = list.findIndex((entry) => entry.taskId === next.taskId);
  if (index === -1) return [...list, next];
  if ((list[index]?.revision ?? -1) >= next.revision) return list;
  const copy = list.slice();
  copy[index] = next;
  return copy;
}

function removeAssembly(list: Assembly[], taskId: string): Assembly[] {
  return list.some((entry) => entry.taskId === taskId)
    ? list.filter((entry) => entry.taskId !== taskId)
    : list;
}

/** Read receipts and task edits have independent clocks; neither may rewind the other. */
function upsertTask(list: Task[], incoming: Task): Task[] {
  const current = list.find((task) => task.id === incoming.id);
  if (!current) return upsert(list, incoming);
  const next =
    current.revision > incoming.revision ||
    (current.revision === incoming.revision && current.updatedAt >= incoming.updatedAt)
      ? current
      : incoming;
  const readState =
    current.readState.revision >= incoming.readState.revision
      ? current.readState
      : incoming.readState;
  if (next === current && readState === current.readState) return list;
  return upsert(list, { ...next, readState });
}

function remove<T extends { id: string }>(list: T[], id: string): T[] {
  return list.some((entry) => entry.id === id) ? list.filter((entry) => entry.id !== id) : list;
}

/**
 * Loads the state while recording the frames that arrive meanwhile, then replays them on
 * top: a frame sent after the core built its answer would otherwise be lost.
 */
export class StateLoader {
  private readonly pending = new Set<BusEventFrame[]>();

  constructor(private readonly applyOne: typeof applyFrame = applyFrame) {}

  async load(fetchState: () => Promise<State>): Promise<State> {
    const buffer: BusEventFrame[] = [];
    this.pending.add(buffer);
    try {
      const state = await fetchState();
      return buffer.reduce((next, frame) => this.applyOne(next, frame), state);
    } finally {
      this.pending.delete(buffer);
    }
  }

  /** Call for every live frame. */
  record(frame: BusEventFrame): void {
    for (const buffer of this.pending) buffer.push(frame);
  }
}

/** A stale HTTP read can add events, but cannot rewind a run delivered by the socket. */
export function mergeFlowRunView(
  current: FlowRunView | undefined,
  incoming: FlowRunView,
): FlowRunView {
  if (!current || current.run.id !== incoming.run.id) return incoming;
  const events = new Map(current.events.map((event) => [event.id, event]));
  for (const event of incoming.events) events.set(event.id, event);
  return {
    run: current.run.revision > incoming.run.revision ? current.run : incoming.run,
    events: [...events.values()].sort((a, b) => a.id - b.id),
  };
}
