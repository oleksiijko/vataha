import { expect, test } from "bun:test";
import { rmSync } from "node:fs";
import {
  agentSchema,
  flowRunSchema,
  flowSchema,
  type ItemOfKind,
  projectSchema,
  taskSchema,
} from "@shared/contracts";
import { newId } from "@shared/ids";
import { eventually } from "../../core/config/test-api";
import { createFakeSessions } from "../../core/tasks/fake-sessions";
import { makeTempDir, startTestCore } from "../../core/testing";
import { type ApiClient, createApiClient } from "../client";
import { createTuiLive } from "./live";

test("TUI authenticates, watches a task across sessions and ignores stale state and old selections", async () => {
  const core = await startTestCore(
    { port: 54531 },
    { sessions: ({ db, bus }) => createFakeSessions(db, bus) },
  );
  const dir = makeTempDir("vataha-tui-test-");
  const request = createApiClient(core.port, core.token);
  let heldPage:
    | { item: ItemOfKind<"question">; ready: () => void; release: Promise<void> }
    | undefined;
  const api: ApiClient = async (method, path, schema, body, revision) => {
    if (heldPage && path.includes("/items?")) {
      const page = heldPage;
      page.ready();
      await page.release;
      return schema.parse({ items: [page.item], hasMore: false });
    }
    return request(method, path, schema, body, revision);
  };
  const live = createTuiLive(api, core.port, core.token);
  try {
    const project = await api("POST", "/api/projects", projectSchema, { path: dir });
    const agent = await api("POST", "/api/agents", agentSchema, { name: "Test", engineId: "fake" });
    const task = await api("POST", "/api/tasks", taskSchema, {
      projectId: project.id,
      agentId: agent.id,
      prompt: "test",
      isolation: "none",
    });
    live.start();
    await eventually(() => (live.getSnapshot().state?.tasks.length ? true : undefined));
    live.select(task.id);
    await eventually(() => (!live.getSnapshot().loading ? true : undefined));
    const current = { ...task, revision: task.revision + 2, title: "New title" };
    core.bus.emit("task.updated", { task: current });
    await eventually(() =>
      live.getSnapshot().state?.tasks[0]?.title === "New title" ? true : undefined,
    );
    core.bus.emit("task.updated", { task });
    await live.refresh();
    // The snapshot is authoritative on reload; a live update during it must win.
    live.applyTask(current);
    live.applyTask(task);
    expect(live.getSnapshot().state?.tasks[0]?.title).toBe("New title");
    const started = await api(
      "POST",
      `/api/tasks/${task.id}/start`,
      taskSchema,
      undefined,
      task.revision,
    );
    expect(started.status).toBe("working");
    const sessionId = await eventually(() => {
      const row = core.db
        .query<{ id: string }, [string]>("SELECT id FROM sessions WHERE task_id = ?")
        .get(task.id);
      return row?.id;
    });
    const item: ItemOfKind<"agent_message"> = {
      id: newId(),
      sessionId,
      turnId: null,
      seq: 1,
      createdAt: Date.now(),
      updatedAt: Date.now(),
      kind: "agent_message",
      text: "hello",
    };
    core.bus.emit("item.upsert", { item });
    core.bus.emit("item.delta", { sessionId, itemId: item.id, delta: " world" });
    await eventually(() => {
      const received = live.getSnapshot().items.items.find((entry) => entry.id === item.id);
      return received?.kind === "agent_message" && received.text === "hello world"
        ? true
        : undefined;
    });
    const pending: ItemOfKind<"question"> = {
      ...item,
      id: newId(),
      kind: "question",
      seq: 2,
      requestId: newId(),
      text: "Continue?",
      options: ["Yes", "No"],
      status: "pending",
      answer: null,
      agentWaiting: true,
    };
    const read = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    heldPage = { item: pending, ready: read.resolve, release: release.promise };
    const refresh = live.details();
    await read.promise;
    core.bus.emit("item.upsert", { item: { ...pending, status: "answered", answer: "No" } });
    await eventually(() =>
      live
        .getSnapshot()
        .items.items.some((entry) => entry.kind === "question" && entry.status === "answered")
        ? true
        : undefined,
    );
    release.resolve();
    await refresh;
    expect(live.getSnapshot().items.items.find((entry) => entry.id === pending.id)).toMatchObject({
      status: "answered",
      answer: "No",
    });
    heldPage = undefined;
    live.select(null);
    core.bus.emit("item.delta", { sessionId, itemId: item.id, delta: " old task" });
    expect(live.getSnapshot().items.items).toEqual([]);
    const flow = await api("POST", "/api/flows", flowSchema, {
      name: "Approval",
      graph: {
        blocks: [
          {
            id: "gate",
            name: "Approval",
            type: "gate",
            prompt: "Approve",
            position: { x: 0, y: 0 },
          },
        ],
        edges: [],
        startBlockId: "gate",
        maxSteps: 20,
      },
    });
    const run = await api(
      "POST",
      `/api/flows/${flow.id}/run`,
      flowRunSchema,
      { projectId: project.id, goal: "Test flow" },
      flow.revision,
    );
    await live.refresh();
    live.select(run.taskId);
    await eventually(() => (live.getSnapshot().run?.id === run.id ? true : undefined));
    expect(live.getSnapshot().run?.snapshot.blocks[0]?.name).toBe("Approval");
    const shown = live.getSnapshot().run;
    if (!shown) throw new Error("Run did not load");
    const newer = { ...shown, revision: shown.revision + 1 };
    core.bus.emit("flow_run.updated", { run: newer });
    await eventually(() =>
      live.getSnapshot().run?.revision === newer.revision ? true : undefined,
    );
    core.bus.emit("flow_run.updated", { run: shown });
    await live.details();
    expect(live.getSnapshot().run?.revision).toBe(newer.revision);
  } finally {
    live.close();
    await core.dispose();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("unauthorized live channel stops reconnecting and reports how to recover", async () => {
  const core = await startTestCore({ port: 54532 });
  const live = createTuiLive(createApiClient(core.port, "invalid"), core.port, "invalid");
  try {
    live.start();
    await eventually(() => (live.getSnapshot().connection === "Unauthorized" ? true : undefined));
    expect(live.getSnapshot().error).toBeTruthy();
  } finally {
    live.close();
    await core.dispose();
  }
});
