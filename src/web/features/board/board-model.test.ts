import { describe, expect, test } from "bun:test";
import type { Task } from "@shared/contracts";
import {
  boardColumns,
  canDropDone,
  isFiltering,
  matchesFilter,
  NO_FILTER,
  taskActions,
} from "./board-model";

function task(n: number, patch: Partial<Task> = {}): Task {
  return {
    id: `tsk${String(n).padStart(9, "0")}`,
    kind: "single",
    parentTaskId: null,
    projectId: "prj000000001",
    agentId: "agt000000001",
    title: `Task ${n}`,
    prompt: `Prompt ${n}`,
    status: "todo",
    attention: null,
    activity: null,
    activityAt: 1_000,
    checks: null,
    position: n,
    isolation: "worktree",
    baseRef: null,
    baseSha: null,
    branch: null,
    worktreePath: null,
    roomId: null,
    flowBlockId: null,
    git: null,
    pullRequest: null,
    usage: null,
    createdAt: 1_000,
    updatedAt: 1_000,
    archivedAt: null,
    readState: { outputSeq: 0, seenSeq: 0, revision: 0 },
    revision: 0,
    ...patch,
  };
}

const titles = (list: Task[] | undefined) => (list ?? []).map((t) => t.title);

describe("boardColumns", () => {
  test("a matching assembly part retains its parent; flow children stay hidden", () => {
    const card = task(1, { kind: "assembly", agentId: null });
    const part = task(2, { parentTaskId: card.id, title: "Cursor pagination" });
    const flow = task(3, { kind: "flow" });
    const child = task(4, { parentTaskId: flow.id, title: "Cursor pagination" });
    const filter = { text: "cursor", agentId: part.agentId };
    expect(boardColumns([card, part, flow, child], filter).get("todo")).toEqual([card]);
    expect(
      boardColumns([card, { ...part, archivedAt: 100 }, flow, child], filter).get("todo"),
    ).toEqual([]);
    expect(taskActions(card)).toEqual({ run: null, markDone: null });
  });

  test("puts every open task in its status column", () => {
    const columns = boardColumns(
      [
        task(1),
        task(2, { status: "working" }),
        task(3, { status: "needs_you" }),
        task(4, { status: "review" }),
        task(5, { status: "done" }),
        task(6, { archivedAt: 9 }),
      ],
      NO_FILTER,
    );
    expect([...columns.keys()]).toEqual(["todo", "working", "needs_you", "review", "done"]);
    expect([...columns.values()].map(titles)).toEqual([
      ["Task 1"],
      ["Task 2"],
      ["Task 3"],
      ["Task 4"],
      ["Task 5"],
    ]);
  });

  test("keeps the core's order, Done newest first", () => {
    const columns = boardColumns(
      [
        task(1, { position: 3 }),
        task(2, { position: 1 }),
        task(3, { status: "done", updatedAt: 10 }),
        task(4, { status: "done", updatedAt: 30 }),
      ],
      NO_FILTER,
    );
    expect(titles(columns.get("todo"))).toEqual(["Task 2", "Task 1"]);
    expect(titles(columns.get("done"))).toEqual(["Task 4", "Task 3"]);
  });
});

describe("matchesFilter", () => {
  const t = task(1, { title: "Fix the flaky checkout test", prompt: "It fails on CI" });

  test("matches every word in the title or the prompt", () => {
    expect(matchesFilter(t, { text: "checkout FLAKY", agentId: null })).toBe(true);
    expect(matchesFilter(t, { text: "ci", agentId: null })).toBe(true);
    expect(matchesFilter(t, { text: "checkout login", agentId: null })).toBe(false);
  });

  test("filters by agent", () => {
    expect(matchesFilter(t, { text: "", agentId: "agt000000001" })).toBe(true);
    expect(matchesFilter(t, { text: "", agentId: "agt000000002" })).toBe(false);
  });

  test("blank text and no agent is no filter", () => {
    expect(isFiltering({ text: "  ", agentId: null })).toBe(false);
    expect(isFiltering({ text: "x", agentId: null })).toBe(true);
    expect(isFiltering({ text: "", agentId: "agt000000001" })).toBe(true);
  });
});

describe("taskActions", () => {
  const needs = (kind: NonNullable<Task["attention"]>["kind"]) =>
    task(1, { status: "needs_you", attention: { kind, detail: "" } });

  test("the action that moves the task forward follows its status", () => {
    expect(taskActions(task(1)).run).toEqual({ kind: "start", label: "Start" });
    expect(taskActions(task(1, { status: "working" })).run?.kind).toBe("stop");
    expect(taskActions(needs("permission")).run?.kind).toBe("stop");
    expect(taskActions(needs("failed")).run).toEqual({ kind: "resume", label: "Retry" });
    expect(taskActions(needs("interrupted")).run).toEqual({ kind: "resume", label: "Continue" });
    expect(taskActions(needs("gate")).run).toBeNull();
    expect(taskActions(task(1, { status: "review" })).run).toBeNull();
    expect(taskActions(task(1, { status: "done" })).run).toBeNull();
  });

  test("a task without an agent cannot start, and says why", () => {
    expect(taskActions(task(1, { agentId: null })).run?.disabledReason).toBe(
      "Choose an agent for the task first",
    );
  });

  test("a flow card is started by its flow, not from the card", () => {
    expect(taskActions(task(1, { kind: "flow" })).run).toBeNull();
  });

  test("mark done needs the agent to have stopped", () => {
    expect(taskActions(task(1, { status: "review" })).markDone).toEqual({});
    expect(taskActions(needs("failed")).markDone).toEqual({});
    expect(taskActions(task(1, { status: "working" })).markDone?.disabledReason).toBeDefined();
    expect(taskActions(needs("question")).markDone?.disabledReason).toBeDefined();
    expect(taskActions(task(1)).markDone).toBeNull();
    expect(taskActions(task(1, { status: "done" })).markDone).toBeNull();
  });
});

test("Done drops exclude busy, archived and family tasks", () => {
  expect(canDropDone(task(1, { status: "review" }))).toBe(true);
  expect(
    canDropDone(task(1, { status: "needs_you", attention: { kind: "failed", detail: "Failed" } })),
  ).toBe(true);
  for (const patch of [
    { status: "todo" },
    { status: "working" },
    { status: "done" },
    { status: "needs_you", attention: { kind: "permission", detail: "Waiting" } },
    { status: "review", archivedAt: 1 },
    { status: "review", kind: "assembly" },
    { status: "review", kind: "flow" },
    { status: "review", parentTaskId: "parent" },
  ] satisfies Partial<Task>[])
    expect(canDropDone(task(1, patch))).toBe(false);
});
