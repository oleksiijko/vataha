// Section 19 limits on the task service: working-task slots and the token budget.

import { afterEach, describe, expect, test } from "bun:test";
import { realpathSync, rmSync } from "node:fs";
import type { Agent, Project, Task } from "@shared/contracts";
import { newId } from "@shared/ids";
import { type Bus, createBus } from "../bus";
import { type Db, openDatabase } from "../db/db";
import { agentToRow, getTask, insertRow, projectToRow } from "../db/rows";
import { HttpError } from "../http/server";
import { createFakeSessions, type FakeSessions } from "../tasks/fake-sessions";
import { createTaskService } from "../tasks/tasks";
import type { CreateTaskInput, TaskRuntime } from "../tasks/types";
import { makeTempDir } from "../testing";
import { makeRepo } from "../workspaces/test-repo";
import { createProjectConfig, type ProjectConfigService } from "./config";

interface Harness {
  db: Db;
  bus: Bus;
  sessions: FakeSessions;
  config: ProjectConfigService;
  tasks: TaskRuntime;
  project: Project;
  create(prompt: string, extra?: Partial<CreateTaskInput>): Promise<Task>;
  task(id: string): Task;
  /** Waits until the task's session exists. */
  sessionOf(id: string): Promise<string>;
  restart(): Promise<void>;
}

const disposers: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const dispose of disposers.splice(0)) await dispose();
});

/** Each task gets its own worktree, so tasks of the project never wait for each other's files. */
async function harness(): Promise<Harness> {
  const dataDir = makeTempDir();
  const folder = await makeRepo();
  const db = openDatabase(dataDir);
  const bus = createBus();
  const sessions = createFakeSessions(db, bus);
  const config = createProjectConfig({ db, bus });
  const now = Date.now();
  const project: Project = {
    id: newId(),
    name: "app",
    path: realpathSync(folder),
    setupCommand: null,
    checkCommand: null,
    createdAt: now,
  };
  insertRow(db, "projects", projectToRow(project));
  const agent: Agent = {
    id: newId(),
    name: "Builder",
    revision: 1,
    engineId: "fake",
    model: null,
    engineMode: null,
    autonomy: "free",
    instructions: "",
    skills: [],
    color: "blue",
    createdAt: now,
    updatedAt: now,
  };
  insertRow(db, "agents", agentToRow(agent));
  const make = () => {
    const tasks = createTaskService({
      db,
      bus,
      sessions,
      dataDir,
      settingsFor: config.settingsFor,
    });
    // As main.ts wires it: a raised limit starts waiting tasks.
    const off = config.onChange((projectId) => tasks.releaseSlots(projectId));
    const dispose = tasks.dispose;
    tasks.dispose = () => {
      off();
      return dispose();
    };
    return tasks;
  };
  const h: Harness = {
    db,
    bus,
    sessions,
    config,
    tasks: make(),
    project,
    create: (prompt, extra = {}) =>
      h.tasks.create({ projectId: project.id, prompt, agentId: agent.id, ...extra }),
    task(id) {
      const task = getTask(db, id);
      if (!task) throw new Error(`No task ${id}`);
      return task;
    },
    async sessionOf(id) {
      await waitFor(() => sessions.created.some((c) => c.taskId === id), `a session for ${id}`);
      const row = db
        .query<{ id: string }, [string]>(
          "SELECT id FROM sessions WHERE task_id = ?1 ORDER BY created_at DESC, rowid DESC",
        )
        .get(id);
      if (!row) throw new Error(`Task ${id} has no session`);
      return row.id;
    },
    async restart() {
      await h.tasks.dispose();
      h.tasks = make();
      // main.ts does this once the core listens.
      h.tasks.releaseSlots();
    },
  };
  disposers.push(async () => {
    await h.tasks.dispose();
    db.close();
    rmSync(dataDir, { recursive: true, force: true });
    rmSync(folder, { recursive: true, force: true });
  });
  return h;
}

async function waitFor(check: () => boolean, label: string, ms = 5_000) {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error(`Timed out waiting for ${label}`);
    await Bun.sleep(5);
  }
}

async function expectHttp(run: () => unknown, status: number): Promise<string> {
  try {
    await run();
  } catch (error) {
    expect(error).toBeInstanceOf(HttpError);
    expect((error as HttpError).status).toBe(status);
    return (error as HttpError).message;
  }
  throw new Error(`Expected an HTTP ${status} error`);
}

const WAITING = "Waiting for a free slot";

describe("the limit of working tasks", () => {
  test("five tasks with a limit of two start in order as slots free", async () => {
    const h = await harness();
    h.config.putConfig(
      h.project.id,
      { limits: { maxWorkingTasks: 2 } },
      h.config.view(h.project.id).revision,
    );
    const order: string[] = [];
    h.bus.on("task.updated", ({ task }) => {
      if (task.status === "working" && !order.includes(task.id)) order.push(task.id);
    });
    const ids: string[] = [];
    for (let i = 1; i <= 5; i++) ids.push((await h.create(`task ${i}`)).id);
    const [a, b, c, d, e] = ids as [string, string, string, string, string];

    for (const id of ids) await h.tasks.begin(id).done;
    await waitFor(() => h.sessions.created.length === 2, "two sessions");
    expect(ids.map((id) => h.task(id).status)).toEqual([
      "working",
      "working",
      "todo",
      "todo",
      "todo",
    ]);
    for (const id of [c, d, e]) expect(h.task(id).activity).toBe(WAITING);
    // Starting a waiting task again keeps its place.
    await h.tasks.begin(c).done;
    expect(h.task(c).activity).toBe(WAITING);

    h.sessions.finish(await h.sessionOf(b), "completed");
    await waitFor(() => h.task(c).status === "working", "c working");
    expect(h.task(d).status).toBe("todo");
    h.sessions.finish(await h.sessionOf(a), "completed");
    await waitFor(() => h.task(d).status === "working", "d working");
    expect(h.task(e)).toMatchObject({ status: "todo", activity: WAITING });
    expect(order).toEqual([a, b, c, d]);

    // A raised limit starts the rest at once.
    h.config.putConfig(
      h.project.id,
      { limits: { maxWorkingTasks: 3 } },
      h.config.view(h.project.id).revision,
    );
    await waitFor(() => h.task(e).status === "working", "e working");
    expect(order).toEqual([a, b, c, d, e]);
  });

  test("waiting tasks keep their order across a restart", async () => {
    const h = await harness();
    h.config.putConfig(
      h.project.id,
      { limits: { maxWorkingTasks: 1 } },
      h.config.view(h.project.id).revision,
    );
    const ids: string[] = [];
    for (let i = 1; i <= 4; i++) ids.push((await h.create(`task ${i}`)).id);
    const [a, b, c, d] = ids as [string, string, string, string];
    // Started out of creation order: the queue follows the order of starting.
    for (const id of [a, c, b, d]) await h.tasks.begin(id).done;
    expect(h.task(a).status).toBe("working");

    await h.restart();
    // The running task was interrupted; it holds no slot, so the first waiting one starts.
    expect(h.task(a)).toMatchObject({ status: "needs_you", attention: { kind: "interrupted" } });
    await waitFor(() => h.task(c).status === "working", "c working");
    expect(h.task(b)).toMatchObject({ status: "todo", activity: WAITING });
    expect(h.task(d)).toMatchObject({ status: "todo", activity: WAITING });
    h.sessions.finish(await h.sessionOf(c), "completed");
    await waitFor(() => h.task(b).status === "working", "b working");
    expect(h.task(d).status).toBe("todo");
  });

  test("stop, archive and remove take a task out of the queue", async () => {
    const h = await harness();
    h.config.putConfig(
      h.project.id,
      { limits: { maxWorkingTasks: 1 } },
      h.config.view(h.project.id).revision,
    );
    const ids: string[] = [];
    for (let i = 1; i <= 5; i++) ids.push((await h.create(`task ${i}`)).id);
    const [a, b, c, d, e] = ids as [string, string, string, string, string];
    for (const id of ids) await h.tasks.begin(id).done;

    await h.tasks.stop(b);
    expect(h.task(b)).toMatchObject({ status: "todo", activity: null });
    await h.tasks.archive(c);
    await h.tasks.remove(d, { force: true });
    h.sessions.finish(await h.sessionOf(a), "completed");
    await waitFor(() => h.task(e).status === "working", "e working");
    expect(h.task(b).status).toBe("todo");
    expect(h.task(c).status).toBe("todo");
  });

  test("subtasks and flow blocks never wait for a slot", async () => {
    const h = await harness();
    h.config.putConfig(
      h.project.id,
      { limits: { maxWorkingTasks: 1 } },
      h.config.view(h.project.id).revision,
    );
    const parent = await h.create("parent");
    await h.tasks.begin(parent.id).done;
    // A reader beside the parent, the way a flow block runs in its card's worktree.
    const child = await h.create("child", { parentTaskId: parent.id, access: "read" });
    await h.tasks.begin(child.id).done;
    expect(h.task(child.id).status).toBe("working");
  });
});

describe("the token budget", () => {
  test("off by default: usage never stops a task", async () => {
    const h = await harness();
    const task = await h.create("work");
    await h.tasks.begin(task.id).done;
    h.sessions.finish(await h.sessionOf(task.id), "completed", {
      usage: { inputTokens: 5_000_000, outputTokens: 1, totalTokens: 5_000_001 },
    });
    await waitFor(() => h.task(task.id).status === "review", "review");
  });

  test("the turn that reaches the budget finishes, then the task needs the user", async () => {
    const h = await harness();
    h.config.putConfig(
      h.project.id,
      { limits: { taskTokenBudget: 10_000 } },
      h.config.view(h.project.id).revision,
    );
    const task = await h.create("work");
    await h.tasks.begin(task.id).done;
    const sessionId = await h.sessionOf(task.id);
    h.sessions.finish(sessionId, "completed", {
      usage: { inputTokens: 4_000, outputTokens: 1_000, totalTokens: 5_000 },
    });
    await waitFor(() => h.task(task.id).status === "review", "review under budget");

    // A message queued behind the turn that reaches the budget never starts.
    await h.tasks.send(task.id, "next step");
    await h.tasks.send(task.id, "and then this");
    expect(h.sessions.running(sessionId)).not.toBeNull();
    h.sessions.finish(sessionId, "completed", {
      usage: { inputTokens: 5_000, outputTokens: 1_000, totalTokens: 6_000 },
    });
    await waitFor(() => h.task(task.id).status === "needs_you", "needs_you");
    expect(h.task(task.id).attention).toEqual({
      kind: "budget",
      detail: "Budget reached: 11,000 of 10,000 tokens used.",
    });
    expect(h.sessions.running(sessionId)).toBeNull();
    expect(h.sessions.isBusy(sessionId)).toBe(false);

    // Messages and a plain continue are refused while over the budget.
    expect(await expectHttp(() => h.tasks.send(task.id, "go on"), 409)).toContain("Budget reached");
    expect(await expectHttp(() => h.tasks.beginResume(task.id), 409)).toContain("override");

    // The override continues: the held message goes out, with a fresh budget from here.
    const { task: continued } = h.tasks.beginResume(task.id, { overrideBudget: true });
    expect(continued.status).toBe("working");
    expect(h.sessions.running(sessionId)).not.toBeNull();
    h.sessions.finish(sessionId, "completed", {
      usage: { inputTokens: 3_000, outputTokens: 1_000, totalTokens: 4_000 },
    });
    await waitFor(() => h.task(task.id).status === "review", "review after override");
    expect(h.task(task.id).usage?.totalTokens).toBe(15_000);
  });

  test("a raised budget continues without an override; the checks run then", async () => {
    const h = await harness();
    h.config.putConfig(
      h.project.id,
      { limits: { taskTokenBudget: 1_000 } },
      h.config.view(h.project.id).revision,
    );
    const task = await h.create("work");
    await h.tasks.begin(task.id).done;
    h.sessions.finish(await h.sessionOf(task.id), "completed", {
      usage: { inputTokens: 1_000, outputTokens: 500, totalTokens: 1_500 },
    });
    await waitFor(() => h.task(task.id).attention?.kind === "budget", "budget");

    h.config.putConfig(
      h.project.id,
      { limits: { taskTokenBudget: 2_000 } },
      h.config.view(h.project.id).revision,
    );
    await h.tasks.beginResume(task.id).done;
    await waitFor(() => h.task(task.id).status === "review", "review");
    // The used tokens still count against the raised budget.
    await h.tasks.send(task.id, "more");
    h.sessions.finish(await h.sessionOf(task.id), "completed", {
      usage: { inputTokens: 400, outputTokens: 200, totalTokens: 600 },
    });
    await waitFor(() => h.task(task.id).attention?.kind === "budget", "budget again");
  });
});
