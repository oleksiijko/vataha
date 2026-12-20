import type { Task, TaskStatus } from "@shared/contracts";

/** DESIGN.md, Board: the columns, in order. */
export const BOARD_COLUMNS: readonly { status: TaskStatus; label: string }[] = [
  { status: "todo", label: "To do" },
  { status: "working", label: "Working" },
  { status: "needs_you", label: "Needs you" },
  { status: "review", label: "Review" },
  { status: "done", label: "Done" },
];

export type BoardFilter = {
  /** Matched against the title and the prompt, case-insensitive. */
  text: string;
  /** null shows every agent's tasks. */
  agentId: string | null;
};

export const NO_FILTER: BoardFilter = { text: "", agentId: null };

export const isFiltering = (filter: BoardFilter) =>
  filter.text.trim() !== "" || filter.agentId !== null;

export function matchesFilter(task: Task, filter: BoardFilter): boolean {
  if (filter.agentId !== null && task.agentId !== filter.agentId) return false;
  const words = filter.text.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return true;
  const haystack = `${task.title}\n${task.prompt}`.toLocaleLowerCase();
  return words.every((word) => haystack.includes(word));
}

/**
 * Open tasks by column. Columns keep the core's order (`position`), except Done, which
 * shows the most recently finished first.
 */
export function boardColumns(tasks: readonly Task[], filter: BoardFilter) {
  const columns = new Map<TaskStatus, Task[]>(BOARD_COLUMNS.map((c) => [c.status, []]));
  for (const task of tasks) {
    if (task.archivedAt !== null || task.parentTaskId !== null) continue;
    const matchingPart =
      task.kind === "assembly" &&
      tasks.some(
        (part) =>
          part.parentTaskId === task.id && part.archivedAt === null && matchesFilter(part, filter),
      );
    if (!matchesFilter(task, filter) && !matchingPart) continue;
    columns.get(task.status)?.push(task);
  }
  for (const [status, list] of columns) {
    list.sort((a, b) =>
      status === "done"
        ? b.updatedAt - a.updatedAt
        : a.position - b.position || a.createdAt - b.createdAt,
    );
  }
  return columns;
}

/** What the card menu offers for a task; a disabled action carries the reason. */
export type TaskActions = {
  /** Start, Stop, Retry or Continue: the action that moves the task forward, if any. */
  run: { kind: "start" | "stop" | "resume"; label: string; disabledReason?: string } | null;
  markDone: { disabledReason?: string } | null;
};

const BUSY_ATTENTION = new Set(["permission", "question"]);

export function taskActions(task: Task): TaskActions {
  if (task.kind === "assembly") return { run: null, markDone: null };
  const waitingInTurn =
    task.status === "needs_you" && BUSY_ATTENTION.has(task.attention?.kind ?? "");
  let run: TaskActions["run"] = null;
  if (task.status === "todo" && task.kind === "single") {
    run =
      task.agentId === null
        ? { kind: "start", label: "Start", disabledReason: "Choose an agent for the task first" }
        : { kind: "start", label: "Start" };
  } else if (task.status === "working" || waitingInTurn) {
    run = { kind: "stop", label: "Stop" };
  } else if (task.status === "needs_you" && task.attention?.kind === "failed") {
    run = { kind: "resume", label: "Retry" };
  } else if (task.status === "needs_you" && task.attention?.kind === "interrupted") {
    run = { kind: "resume", label: "Continue" };
  }

  let markDone: TaskActions["markDone"] = null;
  if (task.status === "review" || task.status === "needs_you") {
    markDone = waitingInTurn ? { disabledReason: "Stop the task before marking it done" } : {};
  } else if (task.status === "working") {
    markDone = { disabledReason: "Stop the task before marking it done" };
  }
  return { run, markDone };
}

/** Only independent, idle tasks can use the board's Done drop target. */
export function canDropDone(task: Task): boolean {
  const action = taskActions(task).markDone;
  return (
    task.kind === "single" &&
    task.parentTaskId === null &&
    task.archivedAt === null &&
    task.status !== "working" &&
    action !== null &&
    !action.disabledReason
  );
}
