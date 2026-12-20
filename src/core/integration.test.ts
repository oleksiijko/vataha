import { apiOf } from "./config/test-api";
// Cross-service tests: the real core with only the fake engine, driven through the HTTP API
// and the WebSocket the UI uses.

import { Database } from "bun:sqlite";
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { ExportDocument, ImportResult, ProjectConfigView } from "@shared/config";
import {
  type AdvisorView,
  type Agent,
  type AgentRecord,
  type ApplyTipResult,
  type Autonomy,
  type Block,
  type Engine,
  engineSchema,
  type Flow,
  type FlowRun,
  type FlowRunView,
  type Item,
  type ItemsPage,
  type NoteView,
  noContentSchema,
  okSchema,
  type Project,
  type RoomWithMembers,
  roomWithMembersSchema,
  type ServerFrame,
  type SetupView,
  serverFrameSchema,
  type Task,
  type TaskStatus,
  taskSchema,
  unsavedWorkSchema,
} from "@shared/contracts";
import { blockAgentIds } from "@shared/flow-graph";
import {
  CHECK_MAX_ROUNDS,
  EARNED_MIN_FINISHED,
  EARNED_MIN_PERMISSIONS,
  ROOM_MAX_WAKES_PER_HOUR,
} from "@shared/limits";
import { z } from "zod";
import { periodOf, projectMetrics } from "./advisor/metrics";
import { DAY, HOUR, MINUTE, seeder } from "./advisor/test-kit";
import { getTask, getTaskSession, listTaskEvents, listTurns } from "./db/rows";
import { fakeEngine, fakeExecEngine } from "./engines/registry";
import { createPermissionPolicy } from "./policy/policy";
import { makeTempDir, startTestCore, type TestCore, untrustedFolder } from "./testing";
import { gitOk } from "./workspaces/git";
import { bunLine, makeRepo, writeFiles } from "./workspaces/test-repo";

const WAIT_MS = 15_000;
setDefaultTimeout(60_000);

/** Records every frame of one authenticated socket. */
class Watcher {
  readonly frames: ServerFrame[] = [];
  private wakers: Array<() => void> = [];

  private constructor(private readonly ws: WebSocket) {
    ws.onmessage = (event) => {
      this.frames.push(serverFrameSchema.parse(JSON.parse(String(event.data))));
      for (const wake of this.wakers.splice(0)) wake();
    };
  }

  static async open(core: TestCore): Promise<Watcher> {
    const ws = new WebSocket(`${core.url.replace(/^http/, "ws")}/ws`);
    const watcher = new Watcher(ws);
    await new Promise<void>((resolve, reject) => {
      ws.onopen = () => resolve();
      ws.onerror = () => reject(new Error("The WebSocket did not open"));
    });
    ws.send(JSON.stringify({ t: "auth", token: core.token }));
    await watcher.until((f) => f.t === "ready", 0);
    return watcher;
  }

  /** The index the next frame will get; pass it to `until` to look only at later frames. */
  mark(): number {
    return this.frames.length;
  }

  watch(sessionId: string): void {
    this.ws.send(JSON.stringify({ t: "watch", sessionId }));
  }

  async until(match: (frame: ServerFrame) => boolean, from: number): Promise<ServerFrame> {
    const deadline = Date.now() + WAIT_MS;
    for (;;) {
      const found = this.frames.slice(from).find(match);
      if (found) return found;
      const left = deadline - Date.now();
      if (left <= 0) throw new Error(`No matching frame within ${WAIT_MS} ms`);
      await new Promise<void>((resolve) => {
        this.wakers.push(resolve);
        setTimeout(resolve, left);
      });
    }
  }

  /** Waits for the task to reach `status` (and the attention kind, when given) after `from`. */
  async status(
    taskId: string,
    status: TaskStatus,
    from: number,
    attention?: NonNullable<Task["attention"]>["kind"],
  ): Promise<Task> {
    const frame = await this.until(
      (f) =>
        f.t === "task.updated" &&
        f.task.id === taskId &&
        f.task.status === status &&
        (attention === undefined || f.task.attention?.kind === attention),
      from,
    );
    if (frame.t !== "task.updated") throw new Error("unreachable");
    return frame.task;
  }

  /** Every status the task went through, as the bus reported it. */
  statusChanges(taskId: string): Array<{ from: TaskStatus | null; to: TaskStatus }> {
    const statuses = this.frames.flatMap((f) =>
      f.t === "task.updated" && f.task.id === taskId ? [f.task.status] : [],
    );
    // Creation is a change from nothing.
    return statuses.flatMap((to, i) => {
      const from = i === 0 ? null : (statuses[i - 1] as TaskStatus);
      return from === to ? [] : [{ from, to }];
    });
  }

  close(): void {
    this.ws.close();
  }
}

/** Polls `read` until it returns something other than undefined. */
async function eventually<T>(read: () => T | undefined | Promise<T | undefined>): Promise<T> {
  const deadline = Date.now() + WAIT_MS;
  for (;;) {
    const value = await read();
    if (value !== undefined) return value;
    if (Date.now() > deadline) throw new Error(`Nothing within ${WAIT_MS} ms`);
    await Bun.sleep(20);
  }
}

function client(core: TestCore) {
  const request = apiOf(core).request;
  return {
    get: <T>(path: string) => request<T>("GET", path),
    post: <T>(path: string, body?: unknown, status = 200) =>
      request<T>("POST", path, body ?? {}, status),
    request,
  };
}

describe("the integrated core", () => {
  let core: TestCore;
  let watcher: Watcher;
  let api: ReturnType<typeof client>;
  const dirs: string[] = [];
  let agentCount = 0;

  beforeAll(async () => {
    core = await startTestCore();
    watcher = await Watcher.open(core);
    api = client(core);
  });

  afterAll(async () => {
    watcher.close();
    await core.dispose();
    for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
  });

  const newProject = async (checkCommand?: string) => {
    const path = makeTempDir("vataha-project-");
    dirs.push(path);
    return api.post<Project>("/api/projects", { path, checkCommand }, 201);
  };
  const newAgent = (autonomy: Autonomy, name = `Agent ${++agentCount}`) =>
    api.post<Agent>("/api/agents", { name, engineId: "fake", autonomy }, 201);
  const newTask = (project: Project, agent: Agent, prompt: string) =>
    api.post<Task>(
      "/api/tasks",
      { prompt, projectId: project.id, agentId: agent.id, isolation: "none" },
      201,
    );
  const items = async (taskId: string) =>
    (await api.get<ItemsPage>(`/api/tasks/${taskId}/items?limit=200`)).items;
  const agentText = async (taskId: string) =>
    (await items(taskId)).flatMap((i) => (i.kind === "agent_message" ? [i.text] : [])).join("\n");
  const turnsOf = (taskId: string) => {
    const session = getTaskSession(core.db, taskId);
    return session ? listTurns(core.db, session.id) : [];
  };
  /** Starts a task and waits until it settles in `status`. */
  const run = async (task: Task, status: TaskStatus = "review") => {
    const mark = watcher.mark();
    await api.post(`/api/tasks/${task.id}/start`, undefined, 202);
    return watcher.status(task.id, status, mark);
  };

  /** (h) Each status change on the bus left exactly one task_events row, in order. */
  const expectOneEventPerStatusChange = (taskId: string) => {
    const changes = watcher.statusChanges(taskId);
    expect(changes.length).toBeGreaterThan(0);
    const rows = listTaskEvents(core.db, { taskId })
      .filter((e) => e.kind === "status")
      .map((e) => {
        const data = e.data as { from: TaskStatus | null; to: TaskStatus };
        return { from: data.from, to: data.to };
      });
    expect(rows).toEqual(changes);
  };

  test("(a) a task runs to review, and its items page back", async () => {
    const project = await newProject();
    const task = await newTask(project, await newAgent("free"), "reply: all done here");
    const done = await run(task);
    expect(done.attention).toBeNull();

    const all = await items(task.id);
    expect(all.map((i) => i.kind)).toEqual(expect.arrayContaining(["user_message"]));
    expect(await agentText(task.id)).toContain("all done here");

    const newest = await api.get<ItemsPage>(`/api/tasks/${task.id}/items?limit=1`);
    expect(newest.items).toHaveLength(1);
    expect(newest.hasMore).toBe(true);
    const before = (newest.items[0] as Item).seq;
    const older = await api.get<ItemsPage>(
      `/api/tasks/${task.id}/items?limit=200&before=${before}`,
    );
    expect(older.hasMore).toBe(false);
    expect([...older.items, ...newest.items].map((i) => i.id)).toEqual(all.map((i) => i.id));

    expect(watcher.statusChanges(task.id)).toEqual([
      { from: null, to: "todo" },
      { from: "todo", to: "working" },
      { from: "working", to: "review" },
    ]);
    expectOneEventPerStatusChange(task.id);
  });

  test("(b) a permission request needs the user, and the answer resumes the turn", async () => {
    const project = await newProject();
    const task = await newTask(project, await newAgent("ask"), "permission: Edit notes.md");
    const waiting = await run(task, "needs_you");
    expect(waiting.attention?.kind).toBe("permission");
    expect(waiting.attention?.detail).toContain("Edit notes.md");

    const request = (await items(task.id)).find((i) => i.kind === "permission");
    if (request?.kind !== "permission") throw new Error("no permission item");
    const allow = request.options.find((o) => o.kind.startsWith("allow"));
    if (!allow) throw new Error("no allow option");

    const mark = watcher.mark();
    await api.post(`/api/permissions/${request.requestId}/answer`, { optionId: allow.id });
    await watcher.status(task.id, "review", mark);
    expect(await agentText(task.id)).toContain(`permission: ${allow.id}`);
    expectOneEventPerStatusChange(task.id);
  });

  test("(c) stop ends a running turn", async () => {
    const project = await newProject();
    const task = await newTask(project, await newAgent("free"), "delay: 20000\nreply: too late");
    const mark = watcher.mark();
    await api.post(`/api/tasks/${task.id}/start`, undefined, 202);
    await watcher.status(task.id, "working", mark);
    await eventually(() =>
      turnsOf(task.id).some((t) => t.status === "running") ? true : undefined,
    );

    const stopped = watcher.mark();
    await api.post(`/api/tasks/${task.id}/stop`);
    await watcher.status(task.id, "review", stopped);
    expect(turnsOf(task.id).map((t) => t.status)).toEqual(["cancelled"]);
    expect(await agentText(task.id)).not.toContain("too late");
    expectOneEventPerStatusChange(task.id);
  });

  test("(d) a check runs as in the user's terminal: the project's .env and bunfig.toml reach it, not the engine", async () => {
    const project = await newProject(
      bunLine(
        "process.exit(process.env.VATAHA_TEST_PRELOADED==='yes' && process.env.VATAHA_TEST_DOTENV==='from-the-folder' ? 0 : 1)",
      ),
    );
    untrustedFolder(project.path);
    const task = await newTask(project, await newAgent("free"), "echo-env: VATAHA_TEST_DOTENV");
    const done = await run(task);
    expect(done.checks).toEqual({ status: "passed", rounds: 0 });
    expect(await agentText(task.id)).toContain("env:VATAHA_TEST_DOTENV unset");
  });

  test("(d) a check that fails once gets one fix round, then the task is in review", async () => {
    // Fails the first time it runs in the project folder, passes after.
    const flaky = bunLine(
      "const f=require('node:fs');const n=f.existsSync('runs')?Number(f.readFileSync('runs','utf8')):0;f.writeFileSync('runs',String(n+1));process.exit(n<1?1:0)",
    );
    const project = await newProject(flaky);
    const task = await newTask(project, await newAgent("free"), "reply: first try");
    const done = await run(task);
    expect(done.checks).toEqual({ status: "passed", rounds: 1 });
    expect(turnsOf(task.id).map((t) => t.origin)).toEqual(["user", "check"]);
    const checks = listTaskEvents(core.db, { taskId: task.id }).filter((e) => e.kind === "check");
    expect(checks.map((e) => (e.data as { passed: boolean }).passed)).toEqual([false, true]);
    expectOneEventPerStatusChange(task.id);
  });

  test("(d) a check that always fails stops after CHECK_MAX_ROUNDS and leaves it to the user", async () => {
    const project = await newProject(bunLine("process.exit(3)"));
    const task = await newTask(project, await newAgent("free"), "reply: trying");
    const mark = watcher.mark();
    await api.post(`/api/tasks/${task.id}/start`, undefined, 202);
    const done = await watcher.status(task.id, "review", mark);
    expect(done.checks?.status).toBe("failed");
    expect(done.checks?.rounds).toBe(CHECK_MAX_ROUNDS);
    expect(turnsOf(task.id)).toHaveLength(1 + CHECK_MAX_ROUNDS);
    const checks = listTaskEvents(core.db, { taskId: task.id }).filter((e) => e.kind === "check");
    expect(checks).toHaveLength(1 + CHECK_MAX_ROUNDS);
    expectOneEventPerStatusChange(task.id);
  });

  test("action routes answer the shapes the contracts give them", async () => {
    const project = await newProject();
    const agent = await newAgent("ask");
    const task = await newTask(project, agent, "permission: Touch a file");
    const parse = async (res: Promise<Response>, schema: z.ZodType, status = 200) => {
      const answer = await res;
      expect(answer.status).toBe(status);
      const text = await answer.text();
      return schema.parse(text === "" ? null : JSON.parse(text));
    };
    const post = (path: string, body: unknown = {}) =>
      core.api(path, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });

    const mark = watcher.mark();
    await parse(post(`/api/tasks/${task.id}/start`), taskSchema, 202);
    await watcher.status(task.id, "needs_you", mark, "permission");
    const request = (await items(task.id)).find((i) => i.kind === "permission");
    if (request?.kind !== "permission") throw new Error("no permission item");
    await parse(post(`/api/permissions/${request.requestId}/answer`, { optionId: null }), okSchema);
    await watcher.status(task.id, "review", mark);
    await parse(
      post(`/api/tasks/${task.id}/done`, { expectedRevision: getTask(core.db, task.id)?.revision }),
      taskSchema,
    );
    await parse(post(`/api/tasks/${task.id}/archive`), taskSchema);
    await parse(post("/api/engines/refresh"), z.array(engineSchema));

    const other = await newTask(project, agent, "reply: hi");
    const room = await api.post<RoomWithMembers>(
      "/api/rooms",
      { name: "Shapes", taskIds: [] },
      201,
    );
    await parse(
      post(`/api/rooms/${room.id}/members`, { taskId: other.id, expectedRevision: room.revision }),
      roomWithMembersSchema,
      201,
    );
    await parse(
      post(`/api/rooms/${room.id}/pause`, { expectedRevision: room.revision + 1 }),
      roomWithMembersSchema,
    );
    await parse(
      post(`/api/rooms/${room.id}/resume`, { expectedRevision: room.revision + 2 }),
      roomWithMembersSchema,
    );
    await parse(
      core.api(`/api/agents/${(await newAgent("free")).id}`, {
        method: "DELETE",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ expectedRevision: 0 }),
      }),
      noContentSchema,
      204,
    );
    await parse(core.api(`/api/tasks/${other.id}`, { method: "DELETE" }), noContentSchema, 204);
  });

  test("DELETE keeps a task whose work would be lost, unless forced", async () => {
    const repo = await makeRepo();
    dirs.push(repo);
    const project = await api.post<Project>("/api/projects", { path: repo }, 201);
    const task = await api.post<Task>(
      "/api/tasks",
      { prompt: "reply: done", projectId: project.id, agentId: (await newAgent("free")).id },
      201,
    );
    const done = await run(task);
    writeFiles(done.worktreePath ?? "", { "draft.md": "not saved\n" });

    const refused = await core.api(`/api/tasks/${task.id}`, { method: "DELETE" });
    expect(refused.status).toBe(409);
    const body = unsavedWorkSchema.parse(await refused.json());
    expect(body).toMatchObject({ unmergedCommits: [], uncommittedFiles: ["draft.md"] });
    expect((await api.get<Task[]>("/api/tasks")).some((t) => t.id === task.id)).toBe(true);

    const forced = await core.api(`/api/tasks/${task.id}?force=true`, { method: "DELETE" });
    expect(forced.status).toBe(204);
    expect(existsSync(done.worktreePath ?? "")).toBe(false);
    const branches = await gitOk(repo, ["branch", "--format=%(refname:short)"]);
    expect(branches.trim()).toBe("main");
  });

  describe("(e, f) rooms", () => {
    let a: Task;
    let b: Task;
    let room: RoomWithMembers;
    const handleOf = (taskId: string) =>
      room.members.find((m) => m.taskId === taskId)?.handle ?? "";

    test("(e) a mention wakes the teammate with a fenced digest", async () => {
      b = await newTask(await newProject(), await newAgent("free", "Beta"), "reply: ready");
      a = await newTask(await newProject(), await newAgent("free", "Alpha"), "reply: placeholder");
      room = await api.post<RoomWithMembers>(
        "/api/rooms",
        { name: "Pair", taskIds: [a.id, b.id] },
        201,
      );
      await run(b);
      // The second line of the message reaches the fake engine as its own line, and makes
      // it echo the prompt it got.
      const post = JSON.stringify({ text: "please look\necho-prompt", to: [handleOf(b.id)] });
      await api.request("PATCH", `/api/tasks/${a.id}`, { prompt: `mcp:room_post ${post}` });
      const mark = watcher.mark();
      await run(a);
      await watcher.status(b.id, "working", mark);
      await watcher.status(b.id, "review", mark);

      expect(await agentText(a.id)).toContain("mcp:room_post ->");
      const echoed = await agentText(b.id);
      expect(echoed).toMatch(/--- BEGIN room messages [0-9a-f]+ ---/);
      expect(echoed).toMatch(/--- END room messages [0-9a-f]+ ---/);
      expect(echoed).toContain("please look");
      expect(turnsOf(b.id).map((t) => t.origin)).toEqual(["user", "wake"]);
      expect((await items(b.id)).some((i) => i.kind === "room_digest")).toBe(true);
    });

    test("(e) a message that names nobody wakes nobody", async () => {
      const turns = turnsOf(b.id).length;
      await api.post(`/api/rooms/${room.id}/messages`, { text: "just so you know" }, 201);
      // Nothing to wait for: check for a while that no turn appears.
      for (const end = Date.now() + 300; Date.now() < end; await Bun.sleep(20)) {
        expect(turnsOf(b.id)).toHaveLength(turns);
      }
      expect(turnsOf(a.id)).toHaveLength(1);
    });

    test("(e) hitting the wake cap pauses the room, and its tasks need the user", async () => {
      // b has been woken once; the user wakes it until the per-hour cap is reached.
      for (let wakes = 1; wakes < ROOM_MAX_WAKES_PER_HOUR; wakes++) {
        const mark = watcher.mark();
        await api.post(`/api/rooms/${room.id}/messages`, { text: `@${handleOf(b.id)} again` }, 201);
        await watcher.status(b.id, "review", mark);
      }
      const turns = turnsOf(b.id).length;
      expect(turns).toBe(1 + ROOM_MAX_WAKES_PER_HOUR);

      const mark = watcher.mark();
      await api.post(
        `/api/rooms/${room.id}/messages`,
        { text: `@${handleOf(b.id)} once more` },
        201,
      );
      const paused = await watcher.until(
        (f) => f.t === "room.updated" && f.room.id === room.id && f.room.paused,
        mark,
      );
      if (paused.t !== "room.updated") throw new Error("unreachable");
      expect(paused.room.pauseReason).toContain(`${ROOM_MAX_WAKES_PER_HOUR} times`);
      await watcher.status(a.id, "needs_you", mark, "room_paused");
      await watcher.status(b.id, "needs_you", mark, "room_paused");
      expect(turnsOf(b.id)).toHaveLength(turns);

      const resumed = watcher.mark();
      await api.post(`/api/rooms/${room.id}/resume`);
      await watcher.status(a.id, "review", resumed);
      await watcher.status(b.id, "review", resumed);
      expectOneEventPerStatusChange(a.id);
      expectOneEventPerStatusChange(b.id);
    });

    test("(f) ask_user goes through the engine's own MCP key and waits for the answer", async () => {
      const agent = await newAgent("free");
      const task = await newTask(
        await newProject(),
        agent,
        `mcp:ask_user ${JSON.stringify({ question: "Which colour?", options: ["red", "blue"] })}`,
      );
      const waiting = await run(task, "needs_you");
      expect(waiting.attention).toEqual({ kind: "question", detail: "Which colour?" });
      const question = (await items(task.id)).find((i) => i.kind === "question");
      if (question?.kind !== "question") throw new Error("no question item");

      const mark = watcher.mark();
      await api.post(`/api/questions/${question.requestId}/answer`, { answer: "blue" });
      await watcher.status(task.id, "review", mark);
      expect(await agentText(task.id)).toMatch(/mcp:ask_user -> .*blue/);
    });

    /** Starts a task whose engine gives up on ask_user after a second, and waits for its turn to end. */
    const questionLeftBehind = async () => {
      const task = await newTask(
        await newProject(),
        await newAgent("free"),
        `mcp-timeout: 1000\nmcp:ask_user ${JSON.stringify({ question: "Which colour?" })}`,
      );
      await run(task, "needs_you");
      const question = await eventually(async () => {
        const found = (await items(task.id)).find((i) => i.kind === "question");
        const ended = turnsOf(task.id)[0]?.status === "completed";
        return found?.kind === "question" && !found.agentWaiting && ended ? found : undefined;
      });
      return { task, question };
    };

    test("(f) a question outlives the engine's patience, and its answer comes as a message", async () => {
      const { task, question } = await questionLeftBehind();
      expect(question.status).toBe("pending");
      expect(await agentText(task.id)).toContain("mcp:ask_user error ->");
      const waiting = watcher.frames
        .flatMap((f) => (f.t === "task.updated" && f.task.id === task.id ? [f.task] : []))
        .at(-1);
      expect(waiting?.status).toBe("needs_you");
      expect(waiting?.attention).toEqual({ kind: "question", detail: "Which colour?" });

      const mark = watcher.mark();
      await api.post(`/api/questions/${question.requestId}/answer`, { answer: "blue" });
      await watcher.status(task.id, "review", mark);
      const after = await items(task.id);
      expect(after.find((i) => i.kind === "question")).toMatchObject({
        status: "answered",
        answer: "blue",
      });
      const messages = after.flatMap((i) => (i.kind === "user_message" ? [i.text] : []));
      expect(messages.at(-1)).toBe('Answer to your question "Which colour?": blue');
      expect(turnsOf(task.id).map((t) => [t.origin, t.status])).toEqual([
        ["user", "completed"],
        ["user", "completed"],
      ]);
      expectOneEventPerStatusChange(task.id);
    });

    test("(f) Stop withdraws a question the engine stopped waiting for", async () => {
      const { task, question } = await questionLeftBehind();
      const mark = watcher.mark();
      await api.post(`/api/tasks/${task.id}/stop`);
      await watcher.status(task.id, "review", mark);
      expect((await items(task.id)).find((i) => i.kind === "question")).toMatchObject({
        status: "cancelled",
        answer: null,
      });
      await api.post(`/api/questions/${question.requestId}/answer`, { answer: "blue" }, 409);
      expect(turnsOf(task.id)).toHaveLength(1);
      expectOneEventPerStatusChange(task.id);
    });

    test("(f) another task's key reaches only its own room", async () => {
      const outsider = await newTask(
        await newProject(),
        await newAgent("free"),
        `mcp:room_post ${JSON.stringify({ text: "hello from outside" })}`,
      );
      const loner = await newTask(await newProject(), await newAgent("free"), "reply: alone");
      const other = await api.post<RoomWithMembers>(
        "/api/rooms",
        { name: "Other", taskIds: [outsider.id, loner.id] },
        201,
      );
      await run(outsider);
      expect(await agentText(outsider.id)).toContain("mcp:room_post ->");

      const texts = async (roomId: string) =>
        (
          await api.get<{ messages: Array<{ text: string }> }>(`/api/rooms/${roomId}/messages`)
        ).messages.map((m) => m.text);
      expect(await texts(other.id)).toContain("hello from outside");
      expect(await texts(room.id)).not.toContain("hello from outside");

      // A task in no room is not offered the room tools at all.
      const solo = await newTask(
        await newProject(),
        await newAgent("free"),
        `mcp:room_post ${JSON.stringify({ text: "anyone?" })}`,
      );
      await run(solo);
      expect(await agentText(solo.id)).toContain("mcp:room_post error ->");

      // An unknown key reaches nothing.
      const res = await fetch(`${core.url}/mcp/not-a-real-key`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
      });
      expect(res.status).toBe(404);
    });
  });
});

describe("(g) a core restart", () => {
  test("keeps a question pending; its answer reaches the agent as its next message", async () => {
    const dataDir = makeTempDir();
    const projectDir = makeTempDir("vataha-project-");
    try {
      const first = await startTestCore({ dataDir });
      const api = client(first);
      const project = await api.post<Project>("/api/projects", { path: projectDir }, 201);
      const agent = await api.post<Agent>(
        "/api/agents",
        { name: "Asker", engineId: "fake", autonomy: "free" },
        201,
      );
      const task = await api.post<Task>(
        "/api/tasks",
        {
          prompt: `mcp:ask_user ${JSON.stringify({ question: "Which colour?" })}`,
          projectId: project.id,
          agentId: agent.id,
          isolation: "none",
        },
        201,
      );
      await api.post(`/api/tasks/${task.id}/start`, undefined, 202);
      const itemsOf = async (core: TestCore) =>
        (await client(core).get<ItemsPage>(`/api/tasks/${task.id}/items?limit=200`)).items;
      const question = await eventually(async () => {
        const found = (await itemsOf(first)).find((i) => i.kind === "question");
        return found?.kind === "question" ? found : undefined;
      });
      await first.stop();

      const second = await startTestCore({ dataDir });
      try {
        const api2 = client(second);
        const taskOf = async () =>
          (await api2.get<Task[]>("/api/tasks")).find((t) => t.id === task.id);
        const waiting = await taskOf();
        expect(waiting?.status).toBe("needs_you");
        expect(waiting?.attention?.kind).toBe("question");
        expect((await itemsOf(second)).find((i) => i.kind === "question")).toMatchObject({
          status: "pending",
          agentWaiting: false,
        });

        const delivery = (await itemsOf(second)).find(
          (item) => item.kind === "question" && item.requestId !== question.requestId,
        );
        if (delivery?.kind !== "question") throw new Error("Missing delivery review");
        expect(delivery.purpose).toBe("delivery_review");
        await api2.post(`/api/questions/${delivery.requestId}/answer`, {
          answer: "Discard message",
        });

        // The second line makes the fake engine echo the message it got.
        await api2.post(`/api/questions/${question.requestId}/answer`, {
          answer: "blue\necho-prompt",
        });
        const done = await eventually(async () => {
          const current = await taskOf();
          return current?.status === "review" ? current : undefined;
        });
        expect(done.attention).toBeNull();
        const after = await itemsOf(second);
        expect(after.find((i) => i.kind === "question")).toMatchObject({ status: "answered" });
        const echoed = after.flatMap((i) => (i.kind === "agent_message" ? [i.text] : [])).at(-1);
        expect(echoed).toContain('Answer to your question "Which colour?": blue');
      } finally {
        await second.stop();
      }
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
      rmSync(projectDir, { recursive: true, force: true });
    }
  });

  test("cancels a pending permission; the task stops and continues on request", async () => {
    const dataDir = makeTempDir();
    const projectDir = makeTempDir("vataha-project-");
    try {
      const first = await startTestCore({ dataDir });
      const api = client(first);
      const project = await api.post<Project>("/api/projects", { path: projectDir }, 201);
      const agent = await api.post<Agent>(
        "/api/agents",
        { name: "Asker", engineId: "fake", autonomy: "ask" },
        201,
      );
      const task = await api.post<Task>(
        "/api/tasks",
        {
          prompt: "permission: Edit notes.md",
          projectId: project.id,
          agentId: agent.id,
          isolation: "none",
        },
        201,
      );
      await api.post(`/api/tasks/${task.id}/start`, undefined, 202);
      const itemsOf = async (core: TestCore) =>
        (await client(core).get<ItemsPage>(`/api/tasks/${task.id}/items?limit=200`)).items;
      const request = await eventually(async () => {
        const found = (await itemsOf(first)).find((i) => i.kind === "permission");
        return found?.kind === "permission" ? found : undefined;
      });
      const waiting = await eventually(async () => {
        const current = (await api.get<Task[]>("/api/tasks")).find((t) => t.id === task.id);
        return current?.status === "needs_you" ? current : undefined;
      });
      const session = getTaskSession(first.db, task.id);
      if (!session) throw new Error("no session");
      const turn = listTurns(first.db, session.id).find((t) => t.status === "running");
      if (!turn) throw new Error("no running turn");
      await first.stop();

      // A crash leaves the rows as they were while the request waited; a clean stop does
      // not, so put them back the way a crash would have left them.
      const db = new Database(join(dataDir, "vataha.sqlite"), { strict: true });
      db.query("UPDATE turns SET status = 'running', ended_at = NULL WHERE id = ?1").run(turn.id);
      db.query("UPDATE tasks SET status = 'needs_you', attention = ?1 WHERE id = ?2").run(
        JSON.stringify(waiting.attention),
        task.id,
      );
      db.query(
        "UPDATE items SET data = json_set(data, '$.status', 'pending', '$.selectedOptionId', NULL) WHERE id = ?1",
      ).run(request.id);
      db.close();

      const second = await startTestCore({ dataDir });
      try {
        const api2 = client(second);
        const uncertain = (await itemsOf(second)).find(
          (item) => item.kind === "question" && item.status === "pending",
        );
        if (uncertain?.kind !== "question") throw new Error("Missing delivery review");
        expect(uncertain.options).toEqual(["Resend message", "Discard message"]);
        await api2.post(`/api/questions/${uncertain.requestId}/answer`, {
          answer: "Discard message",
        });
        const tasks = await api2.get<Task[]>("/api/tasks");
        const stopped = tasks.find((t) => t.id === task.id);
        expect(stopped?.status).toBe("needs_you");
        expect(stopped?.attention?.kind).toBe("interrupted");
        // The Inbox lists the tasks that need the user.
        expect(tasks.filter((t) => t.status === "needs_you").map((t) => t.id)).toContain(task.id);
        const after = await itemsOf(second);
        expect(after.find((i) => i.kind === "permission")).toMatchObject({
          status: "cancelled",
          selectedOptionId: null,
        });
        const notices = after.filter(
          (i) =>
            i.kind === "notice" &&
            i.text ===
              "Vataha restarted while this permission was waiting, so it was cancelled. Continue the task and the agent will ask again.",
        );
        expect(notices).toHaveLength(1);
        expect(listTurns(second.db, session.id).map((t) => t.status)).toEqual(["interrupted"]);

        await api2.post(`/api/tasks/${task.id}/continue`, undefined, 202);
        await eventually(async () => {
          const turns = listTurns(second.db, session.id).map((t) => t.status);
          return turns.join() === "interrupted,completed" ? turns : undefined;
        });
        const done = await eventually(async () => {
          const current = (await api2.get<Task[]>("/api/tasks")).find((t) => t.id === task.id);
          return current?.status === "review" ? current : undefined;
        });
        expect(done.attention).toBeNull();
      } finally {
        await second.stop();
      }
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
      rmSync(projectDir, { recursive: true, force: true });
    }
  });

  test("marks a running turn interrupted, and its task needs the user", async () => {
    const dataDir = makeTempDir();
    const projectDir = makeTempDir("vataha-project-");
    try {
      const first = await startTestCore({ dataDir });
      const api = client(first);
      const project = await api.post<Project>("/api/projects", { path: projectDir }, 201);
      const agent = await api.post<Agent>(
        "/api/agents",
        { name: "Sleeper", engineId: "fake", autonomy: "free" },
        201,
      );
      const task = await api.post<Task>(
        "/api/tasks",
        { prompt: "delay: 20000", projectId: project.id, agentId: agent.id, isolation: "none" },
        201,
      );
      await api.post(`/api/tasks/${task.id}/start`, undefined, 202);
      const session = await eventually(() => getTaskSession(first.db, task.id) ?? undefined);
      const turn = await eventually(() =>
        listTurns(first.db, session.id).find((t) => t.status === "running"),
      );
      await first.stop();

      // A crash leaves the rows as they were while the turn ran; a clean stop does not, so
      // put them back the way a crash would have left them.
      const db = new Database(join(dataDir, "vataha.sqlite"), { strict: true });
      db.query("UPDATE turns SET status = 'running', ended_at = NULL WHERE id = ?1").run(turn.id);
      db.query("UPDATE tasks SET status = 'working', attention = NULL WHERE id = ?1").run(task.id);
      db.close();

      const second = await startTestCore({ dataDir });
      try {
        const after = await client(second).get<Task[]>("/api/tasks");
        const restarted = after.find((t) => t.id === task.id);
        expect(restarted?.status).toBe("needs_you");
        expect(restarted?.attention?.kind).toBe("interrupted");
        expect(listTurns(second.db, session.id).map((t) => t.status)).toEqual(["interrupted"]);
      } finally {
        await second.stop();
      }
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
      rmSync(projectDir, { recursive: true, force: true });
    }
  });
});

describe("wave 2: the advisor, configuration, project notes and flows together", () => {
  let core: TestCore;
  let api: ReturnType<typeof client>;
  const dirs: string[] = [];
  let agentCount = 0;

  beforeAll(async () => {
    core = await startTestCore();
    api = client(core);
  });

  afterAll(async () => {
    await core.dispose();
    for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
  });

  const put = <T>(path: string, body: unknown) => api.request<T>("PUT", path, body);
  const folder = (files: Record<string, string>) => {
    const dir = makeTempDir("vataha-project-");
    dirs.push(dir);
    writeFiles(dir, files);
    return dir;
  };
  const newProject = (path: string) => api.post<Project>("/api/projects", { path }, 201);
  const newAgent = (autonomy: Autonomy) =>
    api.post<Agent>(
      "/api/agents",
      { name: `Crew ${++agentCount}`, engineId: "fake", autonomy },
      201,
    );
  const newTask = (project: Project, agent: Agent, prompt: string, isolation = "none") =>
    api.post<Task>(
      "/api/tasks",
      { prompt, projectId: project.id, agentId: agent.id, isolation },
      201,
    );
  const taskOf = async (id: string) => {
    const task = (await api.get<Task[]>("/api/tasks")).find((t) => t.id === id);
    if (!task) throw new Error(`No task ${id}`);
    return task;
  };
  const settled = (id: string, status: TaskStatus, attention?: string) =>
    eventually(async () => {
      const task = await taskOf(id);
      const match =
        task.status === status && (attention === undefined || task.attention?.kind === attention);
      return match ? task : undefined;
    });
  const agentText = async (taskId: string) =>
    (await api.get<ItemsPage>(`/api/tasks/${taskId}/items?limit=200`)).items
      .flatMap((i) => (i.kind === "agent_message" ? [i.text] : []))
      .join("\n");
  const advisorView = (project: Project) =>
    api.get<AdvisorView>(`/api/advisor?projectId=${project.id}&days=7`);
  /** Puts `.vataha/project.json` in the project and approves it, as the review card does. */
  const approveProjectFile = async (project: Project, file: Record<string, unknown>) => {
    writeFiles(project.path, { ".vataha/project.json": JSON.stringify(file) });
    const { review } = await api.get<ProjectConfigView>(`/api/projects/${project.id}/config`);
    if (!review) throw new Error("The project file was not offered for review");
    expect(review.problem).toBeNull();
    return api.post<ProjectConfigView>(`/api/projects/${project.id}/config/approve`, {
      hash: review.hash,
      decision: "approve",
    });
  };

  test("a task waiting for a free slot is not waiting on the user; a used-up budget is", async () => {
    const path = await makeRepo();
    dirs.push(path);
    const project = await newProject(path);
    await put(`/api/projects/${project.id}/config`, {
      limits: { maxWorkingTasks: 1, taskTokenBudget: 1_000 },
    });
    const agent = await newAgent("free");
    const spender = await newTask(project, agent, "delay: 6000\nusage: 600 600", "worktree");
    const queued = await newTask(project, agent, "reply: my turn", "worktree");
    await api.post(`/api/tasks/${spender.id}/start`, undefined, 202);
    await settled(spender.id, "working");
    await api.post(`/api/tasks/${queued.id}/start`, undefined, 202);
    const waiting = await eventually(async () => {
      const task = await taskOf(queued.id);
      return task.activity === "Waiting for a free slot" ? task : undefined;
    });
    expect(waiting.status).toBe("todo");
    // Queued for a slot is the project's limit at work, not the user's to answer.
    expect((await advisorView(project)).metrics.waitedForYou).toEqual({
      value: 0,
      reason: null,
      sample: 0,
    });

    // The budget is reached when the turn completes: that task waits for the user, and its
    // freed slot starts the queued one.
    await settled(spender.id, "needs_you", "budget");
    await settled(queued.id, "review");
    const after = (await advisorView(project)).metrics.waitedForYou;
    expect(after.sample).toBe(1);
    expect(after.value).toBeGreaterThan(0);
    const metrics = await projectMetrics(core.db, project.id, periodOf(7, Date.now()));
    expect(metrics?.waiting.byReason.map((r) => r.kind)).toEqual(["budget"]);
    const statuses = listTaskEvents(core.db, { taskId: queued.id })
      .filter((e) => e.kind === "status")
      .map((e) => (e.data as { to: TaskStatus }).to);
    expect(statuses).toEqual(["todo", "working", "review"]);
  });

  test("a read-access task lists and adds notes; its engine's tool requests stay the user's", async () => {
    const project = await newProject(folder({ "src/a.ts": "export const a = 1;\n" }));
    const agent = await newAgent("free");
    const reader = await core.services.tasks.create({
      prompt: [
        'mcp:note_add {"kind":"fact","title":"The entry point is src/a.ts","refs":[{"path":"src/a.ts"}]}',
        'mcp:note_list {"paths":["src/a.ts"]}',
      ].join("\n"),
      projectId: project.id,
      agentId: agent.id,
      isolation: "none",
      access: "read",
    });
    await api.post(`/api/tasks/${reader.id}/start`, undefined, 202);
    await settled(reader.id, "review");
    const text = await agentText(reader.id);
    // A note is kept by the app, not written into the workspace: read access does not stop it.
    expect(text).toContain('mcp:note_add -> Saved the note "The entry point is src/a.ts".');
    expect(text).toMatch(
      /mcp:note_list -> [\s\S]*\[fact\] The entry point is src\/a\.ts \(src\/a\.ts\)/,
    );
    expect(await api.get<NoteView[]>(`/api/projects/${project.id}/notes`)).toMatchObject([
      { author: "agent", sourceTaskId: reader.id, freshness: "fresh" },
    ]);

    // An engine that asks before an MCP tool call sends kind "other": for a read task the
    // built-in rule makes it the user's question, whatever the project allows.
    const writer = await newTask(project, agent, "reply: done");
    await api.post(`/api/tasks/${writer.id}/start`, undefined, 202);
    await settled(writer.id, "review");
    const policy = createPermissionPolicy({
      db: core.db,
      rulesFor: () => [{ scope: {}, match: { kind: "other" }, decision: "allow" }],
    });
    const decideFor = (taskId: string) => {
      const session = getTaskSession(core.db, taskId);
      if (!session) throw new Error(`No session for ${taskId}`);
      return policy.decide({
        sessionId: session.id,
        taskId,
        agentId: agent.id,
        request: { kind: "other", title: "note_add", name: "note_add", command: null, paths: [] },
      });
    };
    expect(decideFor(reader.id)).toBe("ask");
    expect(decideFor(writer.id)).toBe("allow");
  });

  test("the first prompt: preamble, the project's instructions, the notes section, the task last", async () => {
    const project = await newProject(folder({ "src/a.ts": "export const a = 1;\n" }));
    await api.post<NoteView>(
      `/api/projects/${project.id}/notes`,
      {
        kind: "fact",
        title: "Sessions start in src/a.ts",
        body: "Read it first.",
        refs: [{ path: "src/a.ts" }],
      },
      201,
    );
    await approveProjectFile(project, {
      instructions: "Answer in English.\nRun the tests before you finish.",
    });
    const task = await newTask(project, await newAgent("free"), "echo-prompt");
    await api.post(`/api/tasks/${task.id}/start`, undefined, 202);
    await settled(task.id, "review");

    // The engine gets two blocks: the preamble with the project's instructions and the notes
    // section after it, then the task's prompt alone, the text the agent acts on.
    const echo = await agentText(task.id);
    const begin = /--- BEGIN project notes ([0-9a-f]{8}) ---/.exec(echo);
    if (!begin) throw new Error(`No notes section in: ${echo}`);
    const at = (text: string) => {
      const index = echo.indexOf(text);
      expect(index).toBeGreaterThanOrEqual(0);
      return index;
    };
    const order = [
      at("Working notes for this task:"),
      at("Instructions for this project:\nAnswer in English.\nRun the tests before you finish."),
      at(begin[0]),
      at("[fact] Sessions start in src/a.ts (src/a.ts)"),
      at(`--- END project notes ${begin[1]} ---`),
      at("Call note_list"),
      at(" | echo-prompt"),
    ];
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(echo.endsWith(" | echo-prompt")).toBe(true);
    expect(echo.split("Instructions for this project:")).toHaveLength(2);
    expect(echo.split("--- BEGIN project notes")).toHaveLength(2);
    // Neither is shown as the user's words: the user's message is the task's prompt only.
    const said = (await api.get<ItemsPage>(`/api/tasks/${task.id}/items?limit=200`)).items.flatMap(
      (i) => (i.kind === "user_message" ? [i.text] : []),
    );
    expect(said).toEqual(["echo-prompt"]);
  });

  test("an applied earned_autonomy tip does not override a project file's deny rule", async () => {
    const project = await newProject(folder({ "README.md": "hello\n" }));
    const now = Date.now();
    const seed = seeder(core.db);
    const agent = seed.agent({
      name: "Steady",
      createdAt: now - 60 * DAY,
      updatedAt: now - 60 * DAY,
    });
    for (let i = 0; i < EARNED_MIN_FINISHED; i++) {
      const task = seed.task(project, agent, { createdAt: now - 2 * DAY });
      seed.path(task, [
        ["working", now - DAY],
        ["review", now - DAY + HOUR],
        ["done", now - HOUR],
      ]);
      if (i < EARNED_MIN_PERMISSIONS) seed.permission(task, now - DAY + MINUTE, "allow");
    }
    await approveProjectFile(project, {
      checkCommand: bunLine("process.exit(0)"),
      rules: [{ scope: {}, match: { command: ["rm"] }, decision: "deny" }],
    });

    const view = await advisorView(project);
    const tipId = `earned_autonomy:agent:${agent.id}`;
    expect(view.tips.map((t) => t.id)).toContain(tipId);
    // The check command in force is the approved file's, not the projects row's.
    expect(view.metrics.checksPassedFirstTime.reason).toBe("No check ran in this period.");
    const applied = await api.post<ApplyTipResult>(
      `/api/advisor/tips/${encodeURIComponent(tipId)}/apply`,
    );
    expect(applied.agent.autonomy).toBe("free");

    // Rules come before autonomy: the deny rule still refuses, the rest runs freely.
    const task = await newTask(
      project,
      applied.agent,
      "permission-run: rm -rf build\npermission-run: ls",
    );
    await api.post(`/api/tasks/${task.id}/start`, undefined, 202);
    await settled(task.id, "review");
    const text = await agentText(task.id);
    expect(text).toContain("permission: reject");
    expect(text).toContain("permission: allow-once");
    expect(text.indexOf("permission: reject")).toBeLessThan(text.indexOf("permission: allow-once"));
    const notices = (
      await api.get<ItemsPage>(`/api/tasks/${task.id}/items?limit=200`)
    ).items.flatMap((i) => (i.kind === "notice" ? [i.text] : []));
    expect(notices).toContain("Refused by rule: rm -rf build");
  });

  test("project rules match a tool by its real name, never its display title", async () => {
    const project = await newProject(folder({ "README.md": "hello\n" }));
    await put(`/api/projects/${project.id}/rules`, {
      rules: [
        { scope: {}, match: { command: ["mcp__github__create_issue"] }, decision: "deny" },
        // Written against Claude Code's display title "files: read_file": never matched.
        { scope: {}, match: { command: ["files", "read_file"] }, decision: "deny" },
      ],
    });
    // As claude-agent-acp 0.117.0 asks: titled "<server>: <tool>", the name in _meta.
    const task = await newTask(
      project,
      await newAgent("free"),
      "mcp-permission: github create_issue\nmcp-permission: files read_file",
    );
    await api.post(`/api/tasks/${task.id}/start`, undefined, 202);
    await settled(task.id, "review");
    const text = await agentText(task.id);
    expect(text.split("\n").filter((l) => l.startsWith("permission:"))).toEqual([
      "permission: reject",
      "permission: allow-once",
    ]);
  });

  test("the setup chat goes through its own policy and gets no project instructions or notes", async () => {
    const project = await newProject(folder({ "README.md": "hello\n" }));
    await put(`/api/projects/${project.id}/config`, { instructions: "Answer in French." });
    await put(`/api/projects/${project.id}/rules`, {
      rules: [{ scope: {}, match: { kind: "other" }, decision: "deny" }],
    });
    await api.post("/api/setup/reset");
    const view = await api.post<SetupView>("/api/setup/send", {
      text: "echo-prompt\nmcp-permission: crew list_projects",
    });
    expect(view.session?.engineId).toBe("fake");
    const texts = await eventually(async () => {
      // A permission result streams in chunks; its prefix is not a finished reply.
      if (!view.session || listTurns(core.db, view.session.id).at(-1)?.status !== "completed")
        return undefined;
      return (await api.get<SetupView>("/api/setup")).items.flatMap((i) =>
        i.kind === "agent_message" ? [i.text] : [],
      );
    });
    const echo =
      texts.find((t) => t.endsWith(" | echo-prompt\nmcp-permission: crew list_projects")) ?? "";
    expect(echo).not.toBe("");
    expect(echo).not.toContain("Instructions for this project");
    expect(echo).not.toContain("project notes");
    // The setup policy allows its own tool by name; a project's deny rule never reaches it.
    expect(texts).toContain("permission: allow-once");
  });

  test("a flow card's chat reports what copyFiles copied, once, as a task's chat does", async () => {
    const repo = await makeRepo({ "README.md": "hi\n", ".gitignore": ".env\n" });
    dirs.push(repo);
    writeFiles(repo, { ".env": "TOKEN=1\n" });
    const project = await newProject(repo);
    await put(`/api/projects/${project.id}/config`, { copyFiles: [".env", "missing.txt"] });
    const check = (id: string): Block => ({
      id,
      name: id,
      position: { x: 0, y: 0 },
      type: "command",
      command: bunLine("process.exit(require('fs').existsSync('.env')?0:7)"),
      timeoutMs: 60_000,
    });
    const flow = await api.post<Flow>(
      "/api/flows",
      {
        name: "Copies",
        graph: {
          blocks: [check("First"), check("Second")],
          edges: [{ id: "e", from: "First", to: "Second", label: "ok" }],
          startBlockId: "First",
          maxSteps: 5,
        },
      },
      201,
    );
    const run = await api.post<FlowRun>(
      `/api/flows/${flow.id}/run`,
      { projectId: project.id, goal: "Check the copy." },
      201,
    );
    const done = await eventually(async () => {
      const view = await api.get<FlowRunView>(`/api/flow-runs/${run.id}`);
      return view.run.status === "completed" ? view : undefined;
    });
    expect(done.run.state.handoffs.map((h) => h.exitCode)).toEqual([0, 0]);
    // The workspace is prepared at the start and before each block; the report comes once.
    const notices = (
      await api.get<ItemsPage>(`/api/tasks/${run.taskId}/items?limit=200`)
    ).items.flatMap((i) => (i.kind === "notice" ? [i.text] : []));
    expect(notices).toEqual(["Copied into the worktree: .env"]);
  });

  test("a flow run takes at most the project's flowMaxSteps, and each retry that many more", async () => {
    const project = await newProject(folder({ "README.md": "hello\n" }));
    await put(`/api/projects/${project.id}/config`, { limits: { flowMaxSteps: 1 } });
    const agent = await newAgent("free");
    const block = (id: string): Block => ({
      id,
      name: id,
      position: { x: 0, y: 0 },
      type: "agent",
      agentId: agent.id,
      instructions: `mcp:finish {"summary":"${id} done"}`,
      access: "write",
    });
    const flow = await api.post<Flow>(
      "/api/flows",
      {
        name: "Two steps",
        graph: {
          blocks: [block("First"), block("Second")],
          edges: [{ id: "e1", from: "First", to: "Second" }],
          startBlockId: "First",
          maxSteps: 5,
        },
      },
      201,
    );
    const run = await api.post<FlowRun>(
      `/api/flows/${flow.id}/run`,
      { projectId: project.id, goal: "Both steps." },
      201,
    );
    const viewWhen = (status: FlowRun["status"]) =>
      eventually(async () => {
        const view = await api.get<FlowRunView>(`/api/flow-runs/${run.id}`);
        return view.run.status === status ? view : undefined;
      });
    // The graph allows 5 steps, the project 1: the second block is past the limit.
    const blocked = await viewWhen("blocked");
    expect(blocked.run.state.blocked).toMatchObject({ kind: "max_steps", blockId: "Second" });
    expect(blocked.run.state.blocked?.reason).toContain("Retry to allow 1 more.");
    await api.post(`/api/flow-runs/${run.id}/retry`, { expectedRevision: blocked.run.revision });
    const done = await viewWhen("completed");
    expect(done.run.state.steps).toBe(2);
  });

  test("an exported race and debate flow imports with every agent reference remapped", async () => {
    const [builder, critic, judge] = [
      await newAgent("ask"),
      await newAgent("ask"),
      await newAgent("ask"),
    ];
    if (!builder || !critic || !judge) throw new Error("No agents");
    const base = { position: { x: 0, y: 0 }, instructions: "Do it." };
    const race: Block = {
      ...base,
      id: "Race",
      name: "Race",
      type: "race",
      contenders: [{ agentId: builder.id }, { agentId: critic.id }],
      judge: { agentId: judge.id },
    };
    const debate: Block = {
      ...base,
      id: "Debate",
      name: "Debate",
      type: "debate",
      authorAgentId: builder.id,
      criticAgentId: critic.id,
      maxRounds: 2,
    };
    const single = (b: Block) => ({ blocks: [b], edges: [], startBlockId: b.id, maxSteps: 20 });
    await api.post<Flow>("/api/flows", { name: "Exported race", graph: single(race) }, 201);
    await api.post<Flow>("/api/flows", { name: "Exported debate", graph: single(debate) }, 201);
    const document = await api.get<ExportDocument>("/api/export");
    const keys = new Set(document.agents.map((a) => a.key));
    const exportedRefs = document.flows
      .filter((f) => f.name.startsWith("Exported "))
      .flatMap((f) => f.graph.blocks.flatMap(blockAgentIds));
    expect(exportedRefs).toHaveLength(5);
    // Keys, never this core's ids.
    for (const ref of exportedRefs) expect(keys.has(ref)).toBe(true);

    const other = await startTestCore();
    try {
      const to = client(other);
      const result = await to.post<ImportResult>("/api/import", { document }, 201);
      expect(result.plan.problems).toEqual([]);
      const ids = new Set((await to.get<Agent[]>("/api/agents")).map((a) => a.id));
      const imported = (await to.get<Flow[]>("/api/flows")).filter((f) =>
        f.name.startsWith("Exported "),
      );
      expect(imported).toHaveLength(2);
      for (const ref of imported.flatMap((f) => f.graph.blocks.flatMap(blockAgentIds))) {
        expect(ids.has(ref)).toBe(true);
      }
      // A flow the flows service would refuse is left out of the import, with its reason.
      const [first] = document.flows;
      if (!first) throw new Error("Nothing was exported");
      const twice = { ...first, name: "Twice", graph: single({ ...race, id: "Other" }) };
      twice.graph.blocks.push(race);
      const dry = await to.post<ImportResult>("/api/import", {
        document: { ...document, flows: [twice] },
        dryRun: true,
      });
      expect(dry.plan.problems).toEqual([
        expect.stringContaining('was left out: Two blocks are named "Race".'),
      ]);
    } finally {
      await other.dispose();
    }
  });

  test("an engine that cannot follow rules: a notice before its first turn, and no earned_autonomy", async () => {
    const exec = await startTestCore({}, { engines: [fakeEngine(), fakeExecEngine("codex")] });
    try {
      const to = client(exec);
      const dir = folder({ "README.md": "hello\n" });
      const project = await to.post<Project>("/api/projects", { path: dir }, 201);
      const plain = await to.post<Project>(
        "/api/projects",
        { path: folder({ "README.md": "hello\n" }) },
        201,
      );
      await to.request("PUT", `/api/projects/${project.id}/rules`, {
        rules: [{ scope: {}, match: { command: ["rm"] }, decision: "deny" }],
      });
      const engines = await to.get<Engine[]>("/api/engines");
      expect(engines.find((e) => e.id === "fake-codex")?.followsRules).toBe(false);
      expect(engines.find((e) => e.id === "fake")?.followsRules).toBe(true);
      const agentOn = (engineId: string, name: string) =>
        to.post<Agent>("/api/agents", { name, engineId, autonomy: "ask" }, 201);
      const codex = await agentOn("fake-codex", "Codex");
      const acp = await agentOn("fake", "Acp");
      const noticesOf = async (taskId: string) =>
        (await to.get<ItemsPage>(`/api/tasks/${taskId}/items?limit=200`)).items.flatMap((i) =>
          i.kind === "notice" ? [i.text] : [],
        );
      const run = async (on: Project, agent: Agent) => {
        const task = await to.post<Task>(
          "/api/tasks",
          { prompt: "reply: done", projectId: on.id, agentId: agent.id, isolation: "none" },
          201,
        );
        await to.post(`/api/tasks/${task.id}/start`, undefined, 202);
        await eventually(async () => {
          const now = (await to.get<Task[]>("/api/tasks")).find((t) => t.id === task.id);
          return now?.status === "review" ? now : undefined;
        });
        return task;
      };
      const warning =
        "Fake codex does not ask before acting, so this project's rules cannot stop it.";

      const warned = await run(project, codex);
      expect(await noticesOf(warned.id)).toEqual([warning]);
      // One notice: a later turn of the same session adds none.
      await to.post(
        `/api/tasks/${warned.id}/send`,
        { text: "reply: again", expectedRevision: getTask(exec.db, warned.id)?.revision },
        200,
      );
      await eventually(async () => {
        const items = (await to.get<ItemsPage>(`/api/tasks/${warned.id}/items?limit=200`)).items;
        return items.some((i) => i.kind === "agent_message" && i.text === "again") || undefined;
      });
      expect(await noticesOf(warned.id)).toEqual([warning]);
      // Not where no rule denies anything, nor for an engine that follows rules.
      expect(await noticesOf((await run(plain, codex)).id)).toEqual([]);
      expect(await noticesOf((await run(project, acp)).id)).toEqual([]);

      // The same clean record earns the tip on the rule-following engine only.
      const now = Date.now();
      const seed = seeder(exec.db);
      const earned = (engineId: string, name: string) => {
        const agent = seed.agent({
          name,
          engineId,
          createdAt: now - 60 * DAY,
          updatedAt: now - 60 * DAY,
        });
        for (let i = 0; i < EARNED_MIN_FINISHED; i++) {
          const task = seed.task(project, agent, { createdAt: now - 2 * DAY });
          seed.path(task, [
            ["working", now - DAY],
            ["review", now - DAY + HOUR],
            ["done", now - HOUR],
          ]);
          if (i < EARNED_MIN_PERMISSIONS) seed.permission(task, now - DAY + MINUTE, "allow");
        }
        return agent;
      };
      const steadyCodex = earned("fake-codex", "Steady codex");
      const steadyAcp = earned("fake", "Steady acp");
      const tipOf = (agent: Agent) => `earned_autonomy:agent:${agent.id}`;
      const view = await to.get<AdvisorView>(`/api/advisor?projectId=${project.id}&days=7`);
      expect(view.tips.map((t) => t.id)).toContain(tipOf(steadyAcp));
      expect(view.tips.map((t) => t.id)).not.toContain(tipOf(steadyCodex));
      await to.request(
        "POST",
        `/api/advisor/tips/${encodeURIComponent(tipOf(steadyCodex))}/apply`,
        undefined,
        409,
      );
      // Only projects where the agent has tasks that are not archived count: an agent whose
      // record was earned elsewhere is held back by one open task in the denying project, and
      // offered the tip again once that task is archived.
      const wanderer = seed.agent({
        name: "Wanderer",
        engineId: "fake-codex",
        createdAt: now - 60 * DAY,
        updatedAt: now - 60 * DAY,
      });
      for (let i = 0; i < EARNED_MIN_FINISHED; i++) {
        const task = seed.task(plain, wanderer, { createdAt: now - 2 * DAY });
        seed.path(task, [
          ["working", now - DAY],
          ["review", now - DAY + HOUR],
          ["done", now - HOUR],
        ]);
        if (i < EARNED_MIN_PERMISSIONS) seed.permission(task, now - DAY + MINUTE, "allow");
      }
      const visit = await to.post<Task>(
        "/api/tasks",
        { prompt: "reply: x", projectId: project.id, agentId: wanderer.id, isolation: "none" },
        201,
      );
      const plainTips = async () =>
        (await to.get<AdvisorView>(`/api/advisor?projectId=${plain.id}&days=7`)).tips.map(
          (t) => t.id,
        );
      expect(await plainTips()).not.toContain(tipOf(wanderer));
      await to.post(`/api/tasks/${visit.id}/archive`);
      expect(await plainTips()).toContain(tipOf(wanderer));

      // Without the deny rule the codex agent's record earns it too.
      await to.request("PUT", `/api/projects/${project.id}/rules`, { rules: [] });
      const after = await to.get<AdvisorView>(`/api/advisor?projectId=${project.id}&days=7`);
      expect(after.tips.map((t) => t.id)).toContain(tipOf(steadyCodex));
    } finally {
      await exec.dispose();
    }
  });

  test("a flow card's notice-only session is never opened, counted or swept at a restart", async () => {
    const dataDir = makeTempDir();
    const repo = await makeRepo();
    dirs.push(dataDir, repo);
    const first = await startTestCore({ dataDir });
    let cardId = "";
    let noticeSessionId = "";
    try {
      const to = client(first);
      const project = await to.post<Project>("/api/projects", { path: repo }, 201);
      await to.request("PATCH", `/api/projects/${project.id}`, {
        setupCommand: bunLine("console.log('ready')"),
      });
      const agent = await to.post<Agent>(
        "/api/agents",
        { name: "Card builder", engineId: "fake", autonomy: "free" },
        201,
      );
      const block: Block = {
        id: "Build",
        name: "Build",
        position: { x: 0, y: 0 },
        type: "agent",
        agentId: agent.id,
        instructions: 'mcp:finish {"summary":"built"}',
        access: "write",
      };
      const flow = await to.post<Flow>(
        "/api/flows",
        {
          name: "Setup first",
          graph: { blocks: [block], edges: [], startBlockId: "Build", maxSteps: 5 },
        },
        201,
      );
      const run = await to.post<FlowRun>(
        `/api/flows/${flow.id}/run`,
        { projectId: project.id, goal: "Build it." },
        201,
      );
      await eventually(async () => {
        const view = await to.get<FlowRunView>(`/api/flow-runs/${run.id}`);
        return view.run.status === "completed" || undefined;
      });
      cardId = run.taskId;
      const notices = getTaskSession(first.db, cardId);
      if (!notices) throw new Error("The setup report has no session");
      noticeSessionId = notices.id;
      expect(notices.engineId).toBe("");
      const cardItems = (await to.get<ItemsPage>(`/api/tasks/${cardId}/items?limit=200`)).items;
      expect(cardItems.map((i) => i.kind)).toEqual(["notice"]);

      // Opening or resuming: refused before any turn exists.
      await to.request(
        "POST",
        `/api/tasks/${cardId}/send`,
        { text: "hello", expectedRevision: getTask(first.db, cardId)?.revision },
        409,
      );
      await to.request("POST", `/api/tasks/${cardId}/continue`, undefined, 409);
      await expect(
        first.services.sessions.prompt(noticeSessionId, { text: "hello", origin: "user" }),
      ).rejects.toThrow("only holds notices");
      // A room message wakes members; the card is not one.
      const card = (await to.get<Task[]>("/api/tasks")).find((t) => t.id === cardId);
      if (!card?.roomId) throw new Error("The card has no room");
      await to.post(`/api/rooms/${card.roomId}/messages`, { text: "Anyone there?" }, 201);
      await Bun.sleep(200);
      expect(listTurns(first.db, noticeSessionId)).toEqual([]);

      // The Advisor and usage count turns, and the notice-only session has none: the card
      // reports no usage, and only the block task's turns are in the agent's record.
      expect(card.usage).toBeNull();
      const blockTurns = (await to.get<Task[]>("/api/tasks"))
        .filter((t) => t.parentTaskId === cardId)
        .flatMap((t) => {
          const session = getTaskSession(first.db, t.id);
          return session ? listTurns(first.db, session.id) : [];
        })
        .filter((t) => t.status === "completed");
      const records = await to.get<AgentRecord[]>("/api/advisor/agents");
      expect(records.find((r) => r.agentId === agent.id)?.medianTurnMs.sample).toBe(
        blockTurns.length,
      );
      expect(records.every((r) => r.agentId !== null)).toBe(true);
      await to.get<AdvisorView>(`/api/advisor?projectId=${project.id}&days=7`);
      expect((await to.get<Engine[]>("/api/engines")).map((e) => e.id)).not.toContain("");
    } finally {
      await first.stop();
    }
    // As a crash mid-run would leave the card: working.
    const db = new Database(join(dataDir, "vataha.sqlite"), { strict: true });
    db.query("UPDATE tasks SET status = 'working', attention = NULL WHERE id = ?1").run(cardId);
    db.close();

    // The restart sweep leaves the card and its notices as they were: its flow owns its
    // status, and the notice-only session had no turn to interrupt.
    const second = await startTestCore({ dataDir });
    try {
      const to = client(second);
      const card = (await to.get<Task[]>("/api/tasks")).find((t) => t.id === cardId);
      expect(card).toMatchObject({ status: "working", attention: null });
      expect(listTurns(second.db, noticeSessionId)).toEqual([]);
      const items = (await to.get<ItemsPage>(`/api/tasks/${cardId}/items?limit=200`)).items;
      expect(items.map((i) => i.kind)).toEqual(["notice"]);
    } finally {
      await second.stop();
    }
  });
});
