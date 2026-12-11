import type { FlowEvent, FlowGraph, FlowReplayEntry, FlowRun, Item, Task } from "@shared/contracts";

export type BlockState =
  | "pending"
  | "active"
  | "done"
  | "blocked"
  | "failed"
  | "skipped"
  | "stopped";
export interface ReplayState {
  blocks: Record<string, BlockState>;
  tasks: Record<string, string[]>;
  edges: Record<string, number>;
}

/** Replays decisions in event order, including repeated visits and same-millisecond events. */
export function stateAt(
  graph: FlowGraph,
  entries: readonly FlowReplayEntry[],
  at: number,
  tasks: readonly Pick<Task, "id" | "flowBlockId">[] = [],
): ReplayState {
  const state: ReplayState = { blocks: {}, tasks: {}, edges: {} };
  const blockForTask = new Map(tasks.map((task) => [task.id, task.flowBlockId]));
  let previous: string | null = null;
  const enter = (id: string, eventId: number) => {
    if (previous && previous !== id) {
      const edge = graph.edges.find((edge) => edge.from === previous && edge.to === id);
      if (edge) state.edges[edge.id] = eventId;
    }
    previous = id;
  };
  const ordered = entries
    .filter((entry) => entry.at <= at)
    .toSorted(
      (a, b) =>
        a.at - b.at || (a.source === "flow" && b.source === "flow" ? a.event.id - b.event.id : 0),
    );
  for (const entry of ordered) {
    // Judges and critics join after block_started. Their creation events belong to the
    // replay too, so their chats become available exactly when those tasks existed.
    if (
      entry.source === "task" &&
      entry.event.kind === "status" &&
      entry.event.data.from === null
    ) {
      const blockId = blockForTask.get(entry.event.taskId);
      if (blockId && !state.tasks[blockId]?.includes(entry.event.taskId)) {
        state.tasks[blockId] = [...(state.tasks[blockId] ?? []), entry.event.taskId];
      }
    }
    if (entry.source !== "flow") continue;
    const event = entry.event;
    const id = "blockId" in event.data ? event.data.blockId : null;
    if (!id) {
      if (event.kind === "stopped") {
        for (const [key, value] of Object.entries(state.blocks)) {
          if (["active", "blocked", "failed"].includes(value)) state.blocks[key] = "stopped";
        }
      }
      continue;
    }
    switch (event.kind) {
      case "block_started":
        enter(id, event.id);
        state.tasks[id] = event.data.taskIds;
        state.blocks[id] = "active";
        break;
      case "gate_waiting":
      case "waiting":
        enter(id, event.id);
        state.blocks[id] = "blocked";
        break;
      case "blocked":
        state.blocks[id] =
          event.data.kind === "debate" || event.data.kind === "max_steps" ? "blocked" : "failed";
        break;
      case "retried":
        state.blocks[id] = "active";
        state.tasks[id] = [];
        break;
      case "skipped":
        state.blocks[id] = "skipped";
        break;
      case "block_finished":
        state.blocks[id] = "done";
        if (event.data.taskId && !state.tasks[id]?.includes(event.data.taskId)) {
          state.tasks[id] = [...(state.tasks[id] ?? []), event.data.taskId];
        }
        break;
      case "approved":
      case "picked":
        state.blocks[id] = "done";
        break;
      case "decided": {
        enter(id, event.id);
        state.blocks[id] = "done";
        const edge = graph.edges.find(
          (edge) => edge.from === id && edge.label === event.data.label,
        );
        if (edge) state.edges[edge.id] = event.id;
        break;
      }
      default:
        break;
    }
  }
  return state;
}

/** The live snapshot wins while its matching event read is still in flight. */
export function liveState(run: FlowRun, events: readonly FlowEvent[]): ReplayState {
  const state = stateAt(
    run.snapshot,
    events.map((event) => ({ source: "flow", at: event.createdAt, event })),
    Infinity,
  );
  const latestByBlock = new Map<string, number>();
  for (const event of events) {
    if ("blockId" in event.data) latestByBlock.set(event.data.blockId, event.createdAt);
  }
  for (const handoff of run.state.handoffs) {
    // A result from an earlier loop visit must not replace a later retry or skip.
    if ((latestByBlock.get(handoff.blockId) ?? -1) < handoff.at)
      state.blocks[handoff.blockId] = "done";
    if (handoff.taskId && !state.tasks[handoff.blockId]?.includes(handoff.taskId)) {
      state.tasks[handoff.blockId] = [...(state.tasks[handoff.blockId] ?? []), handoff.taskId];
    }
  }
  for (const active of run.state.active) {
    state.blocks[active.blockId] = "active";
    state.tasks[active.blockId] = active.taskIds;
  }
  if (run.state.waiting) state.blocks[run.state.waiting.blockId] = "blocked";
  if (run.state.blocked)
    state.blocks[run.state.blocked.blockId] =
      run.state.blocked.kind === "debate" || run.state.blocked.kind === "max_steps"
        ? "blocked"
        : "failed";
  return state;
}

/** Mutable transcript items have no revisions: never expose their later content early. */
export function itemsAt(items: readonly Item[], at: number): Item[] {
  return items.filter((item) => item.createdAt <= at && item.updatedAt <= at);
}

export function eventSentence(event: FlowEvent, graph: FlowGraph): string {
  const blockId = "blockId" in event.data ? event.data.blockId : null;
  const name = blockId
    ? (graph.blocks.find((block) => block.id === blockId)?.name ?? "Removed block")
    : "Run";
  switch (event.kind) {
    case "started":
      return "Run started";
    case "block_started":
      return `${name} started`;
    case "block_finished":
      return `${name} finished`;
    case "gate_waiting":
      return `${name} waits for approval`;
    case "waiting":
      return event.data.reason;
    case "blocked":
      return event.data.reason;
    case "decided":
      return `${name}: ${event.data.label} · ${event.data.detail}`;
    case "picked":
      return `${name}: ${event.data.by === "user" ? "you chose" : "the judge chose"}`;
    case "approved":
      return `${name} approved`;
    case "retried":
      return `${name} retried`;
    case "skipped":
      return `${name} skipped`;
    case "objected":
      return `${name}: critic objected in round ${event.data.round}`;
    case "reminded":
      return `${name}: reminder sent`;
    case "setup":
      return `${name}: setup ${event.data.outcome}`;
    case "stopped":
      return event.data.reason ?? "Run stopped";
    case "completed":
      return "Run completed";
  }
}
