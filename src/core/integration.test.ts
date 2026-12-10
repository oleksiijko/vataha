// Cross-service tests: the real core with only the fake engine, driven through the HTTP API
// and the WebSocket the UI uses.

import { Database } from "bun:sqlite";
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import {
  type Agent,
  type Autonomy,
  engineSchema,
  type Item,
  type ItemsPage,
  noContentSchema,
  okSchema,
  type Project,
  type RoomWithMembers,
  roomWithMembersSchema,
  type ServerFrame,
  serverFrameSchema,
  type Task,
  type TaskStatus,
  taskSchema,
  unsavedWorkSchema,
} from "@shared/contracts";
import { CHECK_MAX_ROUNDS, ROOM_MAX_WAKES_PER_HOUR } from "@shared/limits";
import { z } from "zod";
import { getTaskSession, listTaskEvents, listTurns } from "./db/rows";
import { makeTempDir, startTestCore, type TestCore } from "./testing";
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
  const request = async <T>(method: string, path: string, body?: unknown, status = 200) => {
    const res = await core.api(path, {
      method,
      ...(body === undefined
        ? {}
        : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
    });
    const text = await res.text();
    if (res.status !== status) throw new Error(`${method} ${path}: ${res.status} ${text}`);
    return (text === "" ? null : JSON.parse(text)) as T;
  };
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
    await parse(post(`/api/tasks/${task.id}/done`), taskSchema);
    await parse(post(`/api/tasks/${task.id}/archive`), taskSchema);
    await parse(post("/api/engines/refresh"), z.array(engineSchema));

    const other = await newTask(project, agent, "reply: hi");
    const room = await api.post<RoomWithMembers>(
      "/api/rooms",
      { name: "Shapes", taskIds: [] },
      201,
    );
    await parse(
      post(`/api/rooms/${room.id}/members`, { taskId: other.id }),
      roomWithMembersSchema,
      201,
    );
    await parse(post(`/api/rooms/${room.id}/pause`), roomWithMembersSchema);
    await parse(post(`/api/rooms/${room.id}/resume`), roomWithMembersSchema);
    await parse(
      core.api(`/api/agents/${(await newAgent("free")).id}`, { method: "DELETE" }),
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
        expect(waiting?.attention).toEqual({ kind: "question", detail: "Which colour?" });
        expect((await itemsOf(second)).find((i) => i.kind === "question")).toMatchObject({
          status: "pending",
          agentWaiting: false,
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
        const tasks = await api2.get<Task[]>("/api/tasks");
        const stopped = tasks.find((t) => t.id === task.id);
        expect(stopped?.status).toBe("review");
        expect(stopped?.attention).toBeNull();
        // The Inbox lists the tasks that need the user.
        expect(tasks.filter((t) => t.status === "needs_you")).toEqual([]);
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
