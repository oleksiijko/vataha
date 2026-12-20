import { describe, expect, test } from "bun:test";
import type { Attention, RoomWithMembers, Task } from "@shared/contracts";
import { type InboxEntry, inboxEntries, type Proposal } from "./inbox";

const id = (prefix: string, n: number) => `${prefix}${String(n).padStart(12 - prefix.length, "0")}`;

function task(n: number, patch: Partial<Task> = {}): Task {
  return {
    id: id("tsk", n),
    kind: "single",
    parentTaskId: null,
    projectId: id("prj", 1),
    agentId: id("agt", 1),
    title: `Task ${n}`,
    prompt: `Task ${n}`,
    status: "todo",
    attention: null,
    activity: null,
    activityAt: 1_000 + n,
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
    updatedAt: 1_000 + n,
    archivedAt: null,
    readState: { outputSeq: 0, seenSeq: 0, revision: 0 },
    revision: 0,
    ...patch,
  };
}

const needs = (n: number, kind: Attention["kind"], updatedAt = 1_000 + n) =>
  task(n, { status: "needs_you", attention: { kind, detail: kind }, updatedAt });

function room(n: number, patch: Partial<RoomWithMembers> = {}): RoomWithMembers {
  return {
    revision: 1,
    id: id("rom", n),
    name: `Room ${n}`,
    paused: false,
    pauseReason: null,
    pauseKind: null,
    createdAt: 500,
    members: [],
    ...patch,
  };
}

function proposal(n: number, status: Proposal["status"] = "pending"): Proposal {
  return {
    id: id("itm", n),
    sessionId: id("ses", 1),
    turnId: null,
    seq: n,
    createdAt: 2_000 + n,
    updatedAt: 2_000 + n,
    kind: "proposal",
    revision: 0,
    proposalId: id("prp", n),
    summary: `Proposal ${n}`,
    items: [],
    status,
    results: null,
  };
}

const keys = (entries: InboxEntry[]) => entries.map((entry) => entry.key);

describe("inboxEntries", () => {
  test("landing attention has its own group; normal assembly activity asks for nothing", () => {
    const held = needs(1, "landing");
    expect(
      inboxEntries({
        tasks: [
          held,
          task(2, { kind: "assembly", status: "review", checks: { status: "failed", rounds: 1 } }),
        ],
        rooms: [],
      }).map((entry) => [entry.key, entry.group]),
    ).toEqual([[`task:${held.id}`, "integration"]]);
  });

  test("lists only what waits for the user", () => {
    const entries = inboxEntries({
      tasks: [
        task(1),
        task(2, { status: "working" }),
        task(3, { status: "review" }),
        task(4, { status: "done" }),
        task(5, { status: "review", checks: { status: "passed", rounds: 0 } }),
        needs(6, "permission"),
        task(7, { status: "review", checks: { status: "failed", summary: "1 failed", rounds: 2 } }),
      ],
      rooms: [],
    });
    expect(entries.map((entry) => [entry.key, entry.group])).toEqual([
      [`task:${id("tsk", 6)}`, "requests"],
      [`task:${id("tsk", 7)}`, "checks"],
    ]);
  });

  test("orders by urgency, then the longest wait first", () => {
    const entries = inboxEntries(
      {
        tasks: [
          needs(1, "gate", 10),
          needs(2, "failed", 30),
          needs(3, "question", 50),
          needs(4, "interrupted", 20),
          needs(5, "permission", 40),
          task(6, { status: "review", checks: { status: "failed", rounds: 2 }, updatedAt: 1 }),
        ],
        rooms: [room(1, { paused: true, createdAt: 5 })],
      },
      [proposal(1)],
    );
    expect(entries.map((entry) => entry.group)).toEqual([
      "requests",
      "requests",
      "failed",
      "failed",
      "approval",
      "rooms",
      "checks",
      "proposals",
    ]);
    expect(keys(entries).slice(0, 4)).toEqual([
      `task:${id("tsk", 5)}`,
      `task:${id("tsk", 3)}`,
      `task:${id("tsk", 4)}`,
      `task:${id("tsk", 2)}`,
    ]);
  });

  test("folds tasks held by a paused room into one room entry", () => {
    const paused = room(1, {
      paused: true,
      members: [
        {
          roomId: id("rom", 1),
          taskId: id("tsk", 1),
          handle: "a",
          joinedAt: 0,
          lastReadMessageId: 0,
        },
        {
          roomId: id("rom", 1),
          taskId: id("tsk", 2),
          handle: "b",
          joinedAt: 0,
          lastReadMessageId: 0,
        },
        {
          roomId: id("rom", 1),
          taskId: id("tsk", 3),
          handle: "c",
          joinedAt: 0,
          lastReadMessageId: 0,
        },
      ],
    });
    const entries = inboxEntries({
      tasks: [needs(1, "room_paused"), needs(2, "room_paused"), needs(3, "permission")],
      rooms: [paused, room(2)],
    });
    // The question outranks the pause and stays its own entry; the room counts once.
    expect(keys(entries)).toEqual([`task:${id("tsk", 3)}`, `room:${id("rom", 1)}`]);
    const roomEntry = entries[1];
    expect(roomEntry?.kind === "room" && roomEntry.tasks.map((t) => t.id)).toEqual([
      id("tsk", 1),
      id("tsk", 2),
    ]);
  });

  test("a paused room with nobody waiting still waits for the user", () => {
    const entries = inboxEntries({ tasks: [], rooms: [room(1, { paused: true })] });
    expect(keys(entries)).toEqual([`room:${id("rom", 1)}`]);
  });

  test("a room pause the room list does not show stays a task entry", () => {
    const entries = inboxEntries({ tasks: [needs(1, "room_paused")], rooms: [] });
    expect(entries.map((entry) => [entry.kind, entry.group])).toEqual([["task", "rooms"]]);
  });

  test("leaves out archived tasks and answered proposals", () => {
    const entries = inboxEntries(
      { tasks: [{ ...needs(1, "permission"), archivedAt: 5 }], rooms: [] },
      [proposal(1, "applied"), proposal(2)],
    );
    expect(keys(entries)).toEqual([`proposal:${id("prp", 2)}`]);
  });
});

test("pending configuration reviews count once per project after blocked work", () => {
  const review = {
    summary: null,
    baselineRevision: 1,
    projectId: id("prj", 1),
    projectName: "Shop",
    path: "/work/.vataha/project.json",
    hash: "abc",
    deleted: false,
    changes: [{ field: "Check command", was: "bun test", willBe: "bun run check" }],
    problem: null,
  };
  const entries = inboxEntries({ tasks: [needs(1, "permission")], rooms: [] }, [], [review]);
  expect(entries.map((entry) => [entry.key, entry.group])).toEqual([
    [`task:${id("tsk", 1)}`, "requests"],
    [`config:${id("prj", 1)}`, "config"],
  ]);
  expect(inboxEntries({ tasks: [], rooms: [] }, [], [])).toEqual([]);
});
