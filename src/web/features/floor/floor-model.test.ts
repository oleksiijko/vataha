import { describe, expect, test } from "bun:test";
import type { Agent, Block, RoomWithMembers, Task } from "@shared/contracts";
import { sampleState } from "@/app/preview/sample-data";
import { assignAgent } from "./arrange-model";
import {
  arrangeLayout,
  DESK_CELL,
  deskState,
  deskTip,
  liveLayout,
  messageLines,
} from "./floor-model";

const now = 1_800_000_000_000;
const sample = sampleState(now);
const taskSeed = sample.tasks[0];
const agentSeed = sample.agents[0];
if (!taskSeed || !agentSeed) throw new Error("The sample needs a task and agent.");
const task = (fields: Partial<Task> = {}): Task => ({
  ...taskSeed,
  archivedAt: null,
  parentTaskId: null,
  status: "todo",
  kind: "single",
  updatedAt: now,
  activityAt: now,
  ...fields,
});

describe("Floor layout", () => {
  test("50 agents and 10 rooms are deterministic, disjoint, and contain every desk", () => {
    const agents: Agent[] = Array.from({ length: 50 }, (_, n) => ({
      ...agentSeed,
      id: `agent-${n}`,
      name: `Agent ${n}`,
    }));
    const tasks = agents.map((agent, n) => task({ id: `task-${n}`, agentId: agent.id }));
    const rooms: RoomWithMembers[] = Array.from({ length: 10 }, (_, n) => ({
      revision: 1,
      id: `room-${n}`,
      name: `Room ${n}`,
      createdAt: now,
      paused: false,
      pauseReason: null,
      pauseKind: null,
      members: tasks.slice(n * 5, n * 5 + 5).map((task) => ({
        roomId: `room-${n}`,
        taskId: task.id,
        handle: task.id,
        joinedAt: now,
        lastReadMessageId: 0,
      })),
    }));
    const layout = liveLayout(tasks, agents, rooms, taskSeed.projectId);
    expect(
      liveLayout(
        [...tasks].reverse(),
        [...agents].reverse(),
        [...rooms].reverse(),
        taskSeed.projectId,
      ),
    ).toEqual(layout);
    expect(layout.rooms.flatMap((room) => room.desks)).toHaveLength(50);
    for (const room of layout.rooms) {
      for (const other of layout.rooms.filter((other) => other !== room)) {
        expect(
          room.x + room.width <= other.x ||
            other.x + other.width <= room.x ||
            room.y + room.height <= other.y ||
            other.y + other.height <= room.y,
        ).toBe(true);
      }
      for (const desk of room.desks) {
        expect(desk.x).toBeGreaterThanOrEqual(room.x);
        expect(desk.x + DESK_CELL.width).toBeLessThanOrEqual(room.x + room.width);
        expect(desk.y + DESK_CELL.height).toBeLessThanOrEqual(room.y + room.height);
        for (const other of room.desks.filter((other) => other !== desk)) {
          expect(
            Math.abs(desk.x - other.x) >= DESK_CELL.width ||
              Math.abs(desk.y - other.y) >= DESK_CELL.height,
          ).toBe(true);
        }
      }
    }
  });

  test("outside tasks share an agent's desk, review is newest first, archived and other projects leave", () => {
    const tasks = [
      task({ id: "older", status: "review", updatedAt: now - 1 }),
      task({ id: "newer", status: "review" }),
      task({ id: "queued" }),
      task({ id: "archived", archivedAt: now }),
      task({ id: "elsewhere", projectId: "elsewhere" }),
    ];
    const layout = liveLayout(tasks, [agentSeed], [], taskSeed.projectId);
    expect(layout.rooms).toHaveLength(1);
    expect(layout.rooms[0]?.open).toBe(true);
    expect(layout.rooms[0]?.desks).toHaveLength(1);
    expect(layout.rooms[0]?.desks[0]?.tasks).toHaveLength(3);
    expect(layout.review.map((task) => task.id)).toEqual(["newer", "older"]);
  });

  test("assembly parts have desks, but their integration card only appears in review", () => {
    const card = task({ id: "assembly", kind: "assembly", agentId: null, status: "review" });
    const part = task({ id: "part", parentTaskId: card.id });
    const layout = liveLayout([card, part], [agentSeed], [], taskSeed.projectId);
    expect(layout.rooms.flatMap((room) => room.desks.flatMap((desk) => desk.tasks))).toEqual([
      part,
    ]);
    expect(layout.review).toEqual([card]);
  });

  test("message endpoints follow this room's member tasks, not an agent in another room", () => {
    const tasks = [
      task({ id: "a", agentId: "a" }),
      task({ id: "b", agentId: "b" }),
      task({ id: "other", agentId: "a" }),
    ];
    const rooms: RoomWithMembers[] = [
      {
        revision: 1,
        id: "room",
        name: "Room",
        createdAt: now,
        paused: false,
        pauseReason: null,
        pauseKind: null,
        members: tasks.slice(0, 2).map((task) => ({
          roomId: "room",
          taskId: task.id,
          handle: task.id,
          joinedAt: now,
          lastReadMessageId: 0,
        })),
      },
    ];
    const layout = liveLayout(tasks, [], rooms, taskSeed.projectId);
    const message = {
      id: 1,
      roomId: "room",
      sender: "agent" as const,
      senderTaskId: "a",
      text: "Hi",
      mentions: ["b", "other", "b"],
      depth: 1,
      createdAt: now,
    };
    expect(messageLines(message, layout)).toHaveLength(1);
    expect(messageLines({ ...message, sender: "system" }, layout)).toEqual([]);
    expect(
      messageLines({ ...message, sender: "user", senderTaskId: null }, layout)[0]?.from,
    ).toEqual(layout.you);
  });
});

test("state marks follow the core, with quiet beginning exactly at 60 seconds", () => {
  const working = task({ status: "working" });
  expect(deskState([working], now + 59_999).pulse).toBe(true);
  expect(deskState([working], now + 60_000)).toMatchObject({ pulse: false, quiet: "quiet for 1m" });
  for (const [kind, label] of [
    ["permission", "Needs an answer"],
    ["question", "Needs an answer"],
    ["gate", "Waiting for approval"],
    ["failed", "Failed"],
    ["interrupted", "Interrupted"],
    ["room_paused", "Room paused"],
    ["budget", "Budget reached"],
  ] as const) {
    expect(
      deskState(
        [task({ status: "needs_you", attention: { kind, detail: "from core" } }), working],
        now,
      ),
    ).toMatchObject({ label, pulse: false });
  }
  expect(deskState([task(), task({ id: "another" })], now).todo).toBe(2);
  expect(deskState([task({ status: "done" })], now)).toMatchObject({
    pulse: false,
    quiet: null,
    todo: 0,
    label: "Done",
  });
});

test("Arrange preserves block settings and the single writer; a full or non-agent block refuses", () => {
  const team: Block = {
    id: "team",
    name: "Team",
    type: "team",
    position: { x: 0, y: 0 },
    instructions: "Keep this",
    members: [
      { agentId: "a", role: "author", access: "write" },
      { agentId: "b", role: "reader", access: "read" },
    ],
  };
  const graph = { blocks: [team], edges: [], startBlockId: "team", maxSteps: 20 };
  const next = assignAgent(graph, "team", "c");
  expect(next.blocks[0]).toMatchObject({
    instructions: "Keep this",
    members: [...team.members, { agentId: "c", role: "", access: "read" }],
  });
  expect(graph.blocks[0]?.members).toHaveLength(2);
  expect(() => assignAgent(next, "team", "c")).toThrow("already in");
  const full = assignAgent(assignAgent(next, "team", "d"), "team", "e");
  expect(() => assignAgent(full, "team", "f")).toThrow("at most 5");
  expect(arrangeLayout(graph, []).rooms).toHaveLength(1);
});

test("compound task subjects put the Advisor marker on both affected desks", () => {
  const a = task({ id: "a" });
  const b = task({ id: "b" });
  const tip = {
    id: "file_overlap:task:a+b",
    rule: "file_overlap" as const,
    severity: "warning" as const,
    title: "Two tasks changed the same file",
    evidence: {},
    subject: { kind: "task" as const, id: "a+b" },
    action: { type: "open" as const, route: "/board", label: "Open tasks" },
  };
  for (const entry of [a, b])
    expect(deskTip([tip], { id: entry.id, agent: null, tasks: [entry], x: 0, y: 0 })).toBe(tip);
});

test("review 9: metadata changes do not wake a quiet desk, fresh activity does", () => {
  const working = task({ status: "working", updatedAt: now, activityAt: now - 60_000 });
  expect(deskState([working], now)).toMatchObject({ pulse: false, quiet: "quiet for 1m" });
  expect(deskState([{ ...working, activityAt: now }], now)).toMatchObject({
    pulse: true,
    quiet: null,
  });
});
