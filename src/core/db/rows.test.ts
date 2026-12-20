import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { rmSync } from "node:fs";
import type {
  Agent,
  Connection,
  Flow,
  FlowEvent,
  FlowRun,
  Item,
  Project,
  Room,
  RoomMember,
  RoomMessage,
  Session,
  Task,
  Turn,
} from "@shared/contracts";
import { newId } from "@shared/ids";
import { makeTempDir } from "../testing";
import { type Db, openDatabase } from "./db";
import {
  agentToRow,
  connectionToRow,
  flowEventToRow,
  flowRunToRow,
  flowToRow,
  getAgent,
  getConnection,
  getFlow,
  getFlowRun,
  getFlowRunByTask,
  getItem,
  getProject,
  getRoomMessage,
  getRoomWithMembers,
  getSession,
  getSessionByMcpKey,
  getSessionMcpKey,
  getSetting,
  getTask,
  getTaskSession,
  getTurn,
  insertRow,
  itemToRow,
  listAgents,
  listConnections,
  listFlowEvents,
  listItems,
  listProjects,
  listRoomMessages,
  listSettings,
  listTasks,
  listTurnsByStatus,
  projectToRow,
  roomMemberToRow,
  roomMessageToRow,
  roomToRow,
  sessionToRow,
  taskToRow,
  turnToRow,
} from "./rows";

let dataDir: string;
let db: Db;
beforeAll(() => {
  dataDir = makeTempDir();
  db = openDatabase(dataDir);
});
afterAll(() => {
  db.close();
  rmSync(dataDir, { recursive: true, force: true });
});

const T = 1_760_000_000_000;

const project: Project = {
  id: newId(),
  name: "Shop",
  path: "/work/shop",
  setupCommand: "bun install",
  checkCommand: null,
  createdAt: T,
};

const agent: Agent = {
  revision: 0,
  id: newId(),
  name: "Builder",
  engineId: "claude-code",
  model: "opus",
  engineMode: null,
  autonomy: "free",
  instructions: "Small diffs.",
  skills: [],
  color: "teal",
  createdAt: T,
  updatedAt: T + 1,
};

const room: Room = {
  revision: 1,
  id: newId(),
  name: "Checkout",
  paused: true,
  pauseReason: "Depth",
  pauseKind: "wake-limit",
  createdAt: T,
};

const task: Task = {
  autoResume: null,
  issueUrl: null,
  taskType: "task",
  id: newId(),
  kind: "single",
  parentTaskId: null,
  projectId: project.id,
  agentId: agent.id,
  title: "Add coupons",
  prompt: "Add coupon codes to checkout",
  status: "needs_you",
  attention: { kind: "permission", detail: "Run bun test" },
  activity: "Running tests",
  activityAt: T,
  checks: { status: "failed", summary: "2 tests failed", rounds: 1 },
  position: 1.5,
  isolation: "worktree",
  baseRef: "main",
  baseSha: "a".repeat(40),
  branch: "vataha/add-coupons",
  worktreePath: "/data/worktrees/x",
  roomId: room.id,
  flowBlockId: null,
  git: null,
  pullRequest: null,
  usage: null,
  createdAt: T,
  updatedAt: T,
  archivedAt: null,
  readState: { outputSeq: 0, seenSeq: 0, revision: 0 },
  revision: 0,
};

const session: Session = {
  id: newId(),
  kind: "task",
  taskId: task.id,
  engineId: "claude-code",
  engineSessionId: "engine-1",
  cwd: "/data/worktrees/x",
  createdAt: T,
};
const mcpKey = "k".repeat(64);

const turns: Turn[] = [
  {
    id: newId(),
    sessionId: session.id,
    origin: "user",
    status: "completed",
    stopReason: "end_turn",
    wakeDepth: 0,
    usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15, cachedReadTokens: 3 },
    startedAt: T,
    endedAt: T + 10,
  },
  {
    id: newId(),
    sessionId: session.id,
    origin: "check",
    status: "running",
    stopReason: null,
    wakeDepth: 1,
    usage: { inputTokens: 1, outputTokens: 2, totalTokens: 3 },
    startedAt: T + 20,
    endedAt: null,
  },
];

const base = (seq: number) => ({
  id: newId(),
  sessionId: session.id,
  turnId: turns[0]?.id ?? null,
  seq,
  createdAt: T + seq,
  updatedAt: T + seq,
});

const items: Item[] = [
  { ...base(1), kind: "user_message", text: "Go", queued: false },
  {
    ...base(2),
    kind: "tool_call",
    toolCallId: "call-1",
    title: "Edit cart.ts",
    toolKind: "edit",
    status: "completed",
    input: { path: "cart.ts" },
    content: [{ type: "diff", path: "cart.ts", oldText: "a", newText: "b" }],
    locations: [{ path: "cart.ts", line: 3 }],
  },
  {
    ...base(3),
    kind: "permission",
    requestId: "req-1",
    toolCallId: "call-2",
    options: [{ id: "yes", name: "Allow", kind: "allow_once" }],
    status: "pending",
    selectedOptionId: null,
  },
  {
    ...base(4),
    kind: "proposal",
    revision: 0,
    proposalId: newId(),
    summary: "One project",
    items: [{ op: "add_project", ref: "shop", path: "/work/shop" }],
    status: "pending",
    results: null,
  },
];

const member: RoomMember = {
  roomId: room.id,
  taskId: task.id,
  handle: "builder",
  joinedAt: T,
  lastReadMessageId: 0,
};

const message: Omit<RoomMessage, "id"> = {
  roomId: room.id,
  sender: "agent",
  senderTaskId: task.id,
  text: "Cart API changed",
  mentions: [task.id],
  depth: 1,
  createdAt: T,
};

const flow: Flow = {
  revision: 1,
  id: newId(),
  name: "Plan, build, review",
  graph: {
    blocks: [
      {
        id: "b1",
        type: "agent",
        name: "Build",
        position: { x: 0, y: 0 },
        agentId: agent.id,
        instructions: "",
        access: "write",
      },
      { id: "b2", type: "gate", name: "Approve", position: { x: 200, y: 0 }, prompt: "Ship?" },
    ],
    edges: [{ id: "e1", from: "b1", to: "b2" }],
    startBlockId: "b1",
    maxSteps: 20,
  },
  createdAt: T,
  updatedAt: T,
};

const flowTask: Task = { ...task, id: newId(), kind: "flow", roomId: null, checks: null };

const flowRun: FlowRun = {
  revision: 1,
  id: newId(),
  flowId: flow.id,
  taskId: flowTask.id,
  snapshot: flow.graph,
  state: {
    goal: "Ship coupons",
    projectId: project.id,
    steps: 1,
    active: [{ blockId: "b1", taskIds: [task.id], startedAt: T }],
    handoffs: [],
    waiting: null,
    blocked: null,
  },
  status: "running",
  createdAt: T,
  updatedAt: T,
};

const flowEvent: Omit<FlowEvent, "id"> = {
  flowRunId: flowRun.id,
  kind: "block_started",
  data: { blockId: "b1", taskIds: [task.id] },
  createdAt: T,
};

const connections: Connection[] = [
  {
    id: newId(),
    name: "github",
    transport: "stdio",
    enabled: true,
    config: { command: "gh-mcp", args: ["--stdio"], env: { GH_TOKEN: "secret" } },
    createdAt: T,
  },
  {
    id: newId(),
    name: "docs",
    transport: "http",
    enabled: false,
    config: { url: "https://docs.example/mcp", headers: { Authorization: "Bearer x" } },
    createdAt: T,
  },
];

describe("rows round-trip", () => {
  test("projects and agents", () => {
    insertRow(db, "projects", projectToRow(project));
    insertRow(db, "agents", agentToRow(agent));
    expect(getProject(db, project.id)).toEqual(project);
    expect(listProjects(db)).toEqual([project]);
    expect(getAgent(db, agent.id)).toEqual(agent);
    expect(listAgents(db)).toEqual([agent]);
  });

  test("rooms and tasks", () => {
    insertRow(db, "rooms", roomToRow(room));
    insertRow(db, "tasks", taskToRow(task));
    expect(getTask(db, task.id)).toEqual({
      ...task,
      launch: null,
      refreshLaunch: false,
      existingBranch: null,
      issueNumber: null,
    });
  });

  test("sessions and their MCP key", () => {
    insertRow(db, "sessions", sessionToRow(session, mcpKey));
    expect(getSession(db, session.id)).toEqual({ ...session, launch: null });
    expect(getTaskSession(db, task.id)).toEqual({ ...session, launch: null });
    expect(getSessionByMcpKey(db, mcpKey)).toEqual({ ...session, launch: null });
    expect(getSessionMcpKey(db, session.id)).toBe(mcpKey);
  });

  test("turns, and task usage summed from them", () => {
    for (const turn of turns) insertRow(db, "turns", turnToRow(turn));
    expect(getTurn(db, turns[0]?.id ?? "")).toEqual(turns[0] ?? null);
    expect(listTurnsByStatus(db, "running")).toEqual([turns[1] as Turn]);
    expect(getTask(db, task.id)?.usage).toEqual({
      inputTokens: 11,
      outputTokens: 7,
      totalTokens: 18,
      cachedReadTokens: 3,
    });
  });

  test("items of several kinds, paged by seq", () => {
    for (const item of items) insertRow(db, "items", itemToRow(item));
    for (const item of items) expect(getItem(db, item.id)).toEqual(item);
    const newest = listItems(db, session.id, { limit: 2 });
    expect(newest.items.map((i) => i.seq)).toEqual([3, 4]);
    expect(newest.hasMore).toBe(true);
    const older = listItems(db, session.id, { before: 3, limit: 2 });
    expect(older.items.map((i) => i.seq)).toEqual([1, 2]);
    expect(older.hasMore).toBe(false);
  });

  test("room members and messages", () => {
    insertRow(db, "room_members", roomMemberToRow(member));
    expect(getRoomWithMembers(db, room.id)).toEqual({
      ...room,
      revision: room.revision + 1,
      members: [member],
    });
    const id = insertRow(db, "room_messages", roomMessageToRow(message));
    expect(getRoomMessage(db, id)).toEqual({ id, ...message });
    expect(listRoomMessages(db, room.id, { limit: 10 })).toEqual({
      messages: [{ id, ...message }],
      hasMore: false,
    });
  });

  test("flows, runs and events", () => {
    insertRow(db, "flows", flowToRow(flow));
    insertRow(db, "tasks", taskToRow(flowTask));
    insertRow(db, "flow_runs", flowRunToRow(flowRun));
    const eventId = insertRow(db, "flow_events", flowEventToRow(flowEvent));
    expect(getFlow(db, flow.id)).toEqual(flow);
    expect(getFlowRun(db, flowRun.id)).toEqual(flowRun);
    expect(getFlowRunByTask(db, flowTask.id)).toEqual(flowRun);
    expect(listFlowEvents(db, flowRun.id)).toEqual([{ id: eventId, ...flowEvent } as FlowEvent]);
  });

  test("connections keep their secrets in the row", () => {
    for (const c of connections) insertRow(db, "connections", connectionToRow(c));
    for (const c of connections) expect(getConnection(db, c.id)).toEqual(c);
    expect(listConnections(db)).toHaveLength(2);
  });

  test("settings hold JSON values", () => {
    insertRow(db, "settings", { key: "theme", value: JSON.stringify("dark") });
    insertRow(db, "settings", { key: "engines.custom", value: JSON.stringify([{ id: "x" }]) });
    expect(getSetting(db, "theme")).toBe("dark");
    expect(getSetting(db, "missing")).toBeUndefined();
    expect(listSettings(db)).toEqual({ "engines.custom": [{ id: "x" }], theme: "dark" });
  });

  test("archived tasks are hidden unless asked for", () => {
    const archived: Task = { ...task, id: newId(), roomId: null, archivedAt: T + 5 };
    insertRow(db, "tasks", taskToRow(archived));
    expect(listTasks(db).map((t) => t.id)).not.toContain(archived.id);
    expect(listTasks(db, { includeArchived: true }).map((t) => t.id)).toContain(archived.id);
  });

  test("a corrupt JSON column fails with the table, row and column named", () => {
    db.run('UPDATE tasks SET attention = \'{"kind":"nope"}\' WHERE id = ?1', [task.id]);
    expect(() => getTask(db, task.id)).toThrow(
      new RegExp(`Row ${task.id} in tasks is invalid.*attention`, "s"),
    );
  });
});
