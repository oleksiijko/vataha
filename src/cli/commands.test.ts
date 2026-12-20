import { afterEach, expect, spyOn, test } from "bun:test";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { agentLaunchSchema } from "@shared/config";
import { agentSchema, projectSchema, taskSchema } from "@shared/contracts";
import { revisionHeaderSchema } from "@shared/revision";
import { eventually } from "../core/config/test-api";
import { createFakeSessions } from "../core/tasks/fake-sessions";
import { makeTempDir, startTestCore, type TestCore } from "../core/testing";
import { createApiClient } from "./client";
import { isApiCommand, parseCommand, runCommand, selectEntity } from "./commands";

let core: TestCore | undefined;
const folders: string[] = [];
afterEach(async () => {
  await core?.dispose();
  core = undefined;
  for (const path of folders.splice(0)) rmSync(path, { recursive: true, force: true });
});

test("parsing keeps lifecycle commands, rejects unknown flags and ambiguous names", () => {
  expect(isApiCommand(["start", "--background", "--no-open"])).toBe(false);
  expect(isApiCommand(["start", "task-id", "--json"])).toBe(true);
  expect(isApiCommand(["logs", "task-id", "--follow"])).toBe(true);
  expect(() => parseCommand(["ls", "--force"])).toThrow();
  for (const value of ["", " ", "-1", "1.5", "NaN"])
    expect(revisionHeaderSchema.safeParse(value).success).toBe(false);
  expect(() =>
    selectEntity(
      [
        { id: "a", name: "same" },
        { id: "b", name: "same" },
      ],
      "same",
      "agent",
    ),
  ).toThrow("More than one");
  expect(selectEntity([{ id: "a", name: "same" }], "a", "agent").id).toBe("a");
});

test("CLI task, configuration, preview, and removal commands use the running core", async () => {
  core = await startTestCore({}, { sessions: ({ db, bus }) => createFakeSessions(db, bus) });
  const api = createApiClient(core.port, core.token);
  const projectDir = makeTempDir();
  folders.push(projectDir);
  const project = await api("POST", "/api/projects", projectSchema, {
    path: projectDir,
    name: "CLI project",
  });
  const agent = await api("POST", "/api/agents", agentSchema, {
    name: "CLI agent",
    engineId: "fake",
  });
  const output: string[] = [];
  const stdout = spyOn(console, "log").mockImplementation((value: unknown) => {
    output.push(String(value));
  });
  const stderr = spyOn(console, "error").mockImplementation(() => {});
  const run = async (args: string[]): Promise<unknown> => {
    output.length = 0;
    await runCommand([...args, "--json"], api);
    return JSON.parse(output.at(-1) ?? "null");
  };
  try {
    const task = taskSchema.parse(
      await run([
        "add",
        "--project",
        project.name,
        "--agent",
        agent.name,
        "--prompt",
        "CLI prompt",
      ]),
    );
    expect(await run(["ls", "--project", project.id, "--status", "todo"])).toEqual([task]);
    expect(taskSchema.parse(await run(["show", task.id])).id).toBe(task.id);
    await api("PATCH", `/api/agents/${agent.id}/launch`, agentLaunchSchema, {
      args: ["--fixture"],
      expectedRevision: agent.revision,
    });
    const copied = agentSchema.parse(
      await run(["agents", "duplicate", agent.id, "--name", "Copy"]),
    );
    expect(copied.instructions).toBe(agent.instructions);
    expect((await api("GET", `/api/agents/${copied.id}/launch`, agentLaunchSchema)).args).toEqual([
      "--fixture",
    ]);
    await expect(run(["config", "set", "archivedHistoryRetentionDays", '"bad"'])).rejects.toThrow();
    expect(await run(["config", "set", "archivedHistoryRetentionDays", "30"])).toMatchObject({
      archivedHistoryRetentionDays: 30,
      revision: 1,
    });
    expect(await run(["config", "get", "archivedHistoryRetentionDays"])).toBe(30);
    expect(await run(["compact", "--dry-run"])).toMatchObject({ revision: 1, busy: false });
    expect(await run(["compact", "--yes"])).toMatchObject({ revision: 2 });
    const bundle = join(projectDir, "crew.json");
    expect(await run(["export", bundle, "--yes"])).toMatchObject({ agents: ["CLI agent", "Copy"] });
    expect(await run(["import", bundle, "--dry-run"])).toMatchObject({ applied: false });
    expect(await run(["import", bundle, "--yes"])).toMatchObject({ applied: true });
    await run(["archive", task.id]);
    expect(await run(["ls"])).toEqual([]);
    expect(await run(["ls", "--archived"])).toHaveLength(1);
    await run(["unarchive", task.id]);
    const stale = task;
    await expect(
      api(
        "DELETE",
        `/api/tasks/${task.id}`,
        (await import("@shared/contracts")).noContentSchema,
        undefined,
        stale.revision,
      ),
    ).rejects.toThrow("changed since");
    expect(await run(["rm", task.id, "--yes"])).toEqual({ removed: task.id });
    await expect(
      api(
        "DELETE",
        `/api/projects/${project.id}`,
        (await import("@shared/contracts")).noContentSchema,
        undefined,
        1,
      ),
    ).rejects.toThrow("changed since");
    expect(await run(["projects", "rm", project.id, "--yes"])).toEqual({ removed: project.id });
  } finally {
    stdout.mockRestore();
    stderr.mockRestore();
  }
});

test("CLI JSON failure explains a stopped core without opening the app", async () => {
  const dataDir = makeTempDir();
  folders.push(dataDir);
  const child = Bun.spawn(
    [
      process.execPath,
      "--no-env-file",
      join(import.meta.dir, "index.ts"),
      "info",
      "--json",
      "--no-open",
    ],
    {
      env: {
        ...process.env,
        VATAHA_DATA_DIR: dataDir,
        VATAHA_PORT: "4839",
        VATAHA_FAKE_ENGINE: "1",
      },
      stdout: "pipe",
      stderr: "pipe",
    },
  );
  const [out, err, status] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  expect(status).toBe(1);
  expect(out).toBe("");
  expect(JSON.parse(err).error).toContain("core is not running");
});

test("CLI starts, answers, sends, follows logs, cancels and starts a flow through HTTP", async () => {
  core = await startTestCore();
  const api = createApiClient(core.port, core.token);
  const folder = makeTempDir();
  folders.push(folder);
  const project = await api("POST", "/api/projects", projectSchema, { path: folder });
  const agent = await api("POST", "/api/agents", agentSchema, {
    name: "Interactive",
    engineId: "fake",
  });
  const output: string[] = [];
  const stdout = spyOn(console, "log").mockImplementation((value: unknown) => {
    output.push(String(value));
  });
  const run = async (args: string[]): Promise<unknown> => {
    output.length = 0;
    await runCommand([...args, "--json"], api);
    return JSON.parse(output.at(-1) ?? "null");
  };
  try {
    const { flowSchema, flowRunSchema, flowRunViewSchema, itemsPageSchema, stateSchema } =
      await import("@shared/contracts");
    const task = taskSchema.parse(
      await run([
        "add",
        "--prompt",
        "permission: inspect",
        "--project",
        project.id,
        "--agent",
        agent.id,
        "--start",
      ]),
    );
    const waitForStatus = async (status: string) => {
      for (let n = 0; n < 100; n++) {
        const current = (await api("GET", "/api/state", stateSchema)).tasks.find(
          (entry) => entry.id === task.id,
        );
        if (current?.status === status) return;
        await Bun.sleep(20);
      }
      throw new Error(`Task did not reach ${status}`);
    };
    await waitForStatus("needs_you");
    expect(await run(["answer", task.id, "allow-once", "--permission"])).toEqual({ ok: true });
    await waitForStatus("review");
    await run(["send", task.id, "plan-review: Fix login"]);
    await waitForStatus("needs_you");
    await expect(run(["answer", task.id, "approve", "--permission"])).rejects.toThrow(
      "--plan-revision",
    );
    await expect(
      run([
        "answer",
        task.id,
        "approve",
        "--permission",
        "--plan-revision",
        "1",
        "--plan-text",
        "Fix login",
      ]),
    ).rejects.toThrow("changed since");
    await expect(
      run([
        "answer",
        task.id,
        "approve",
        "--permission",
        "--plan-revision",
        "0",
        "--plan-text",
        "Old plan",
      ]),
    ).rejects.toThrow("plan changed");
    expect(
      await run([
        "answer",
        task.id,
        "approve",
        "--permission",
        "--plan-revision",
        "0",
        "--plan-text",
        "Fix login",
      ]),
    ).toEqual({ ok: true });
    await waitForStatus("review");
    await run(["send", task.id, "reply: follow-up"]);
    await waitForStatus("review");
    await run(["logs", task.id]);
    expect(output.some((line) => line.includes("follow-up"))).toBe(true);
    await expect(run(["answer", task.id, "allow-once", "--permission"])).rejects.toThrow(
      "No pending",
    );
    output.length = 0;
    const follow = runCommand(["logs", task.id, "--follow", "--json"], api);
    try {
      for (let n = 0; n < 100 && !output.length; n++) await Bun.sleep(10);
      expect(output.length).toBeGreaterThan(0);
    } finally {
      process.emit("SIGINT");
      await follow;
    }
    await run(["send", task.id, "delay: 5000"]);
    await waitForStatus("working");
    await run(["cancel", task.id]);
    await waitForStatus("review");
    const page = await api("GET", `/api/tasks/${task.id}/items`, itemsPageSchema);
    expect(page.items.length).toBeGreaterThan(0);
    const flow = await api("POST", "/api/flows", flowSchema, {
      name: "CLI flow",
      graph: {
        blocks: [
          {
            id: "gate",
            type: "gate",
            name: "Approve",
            position: { x: 0, y: 0 },
            mode: "approve",
            prompt: "Approve this work?",
          },
        ],
        edges: [],
        startBlockId: "gate",
        maxSteps: 10,
      },
    });
    await expect(
      api(
        "POST",
        `/api/flows/${flow.id}/run`,
        flowRunSchema,
        { projectId: project.id, goal: "Stale" },
        0,
      ),
    ).rejects.toThrow("changed since");
    const started = flowRunSchema.parse(
      await run(["flows", "run", flow.id, "--project", project.id, "--goal", "Wait for approval"]),
    );
    expect(flowRunViewSchema.parse(await run(["flows", "status", started.id])).run.id).toBe(
      started.id,
    );
    const waiting = await eventually(async () => {
      const view = flowRunViewSchema.parse(await run(["flows", "status", started.id]));
      return view.run.status === "waiting" ? view.run : undefined;
    }, "CLI gate");
    const approve = ["flows", "approve", started.id];
    await expect(run(approve)).rejects.toThrow("--revision");
    await expect(run([...approve, "--revision", "0"])).rejects.toThrow("changed since");
    const approved = await run([
      ...approve,
      "--revision",
      String(waiting.revision),
      "--note",
      "Keep compatibility.",
    ]);
    expect(flowRunSchema.parse(approved).status).toBe("completed");
    await expect(run([...approve, "--revision", String(waiting.revision)])).rejects.toThrow(
      "changed since",
    );
  } finally {
    stdout.mockRestore();
  }
}, 15_000);
