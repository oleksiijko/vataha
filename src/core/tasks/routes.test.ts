import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type Agent, newProjectSchema, type Project, type Task } from "@shared/contracts";
import { newId } from "@shared/ids";
import { getTask } from "../db/rows";
import { makeTempDir, startTestCore, type TestCore } from "../testing";
import { makeRepo } from "../workspaces/test-repo";
import { createFakeSessions, type FakeSessions } from "./fake-sessions";

let core: TestCore;
let sessions: FakeSessions;
let repo: string;
let plain: string;

beforeAll(async () => {
  repo = realpathSync(await makeRepo());
  plain = makeTempDir("vataha-plain-");
  core = await startTestCore(
    {},
    {
      sessions: ({ db, bus }) => {
        sessions = createFakeSessions(db, bus);
        return sessions;
      },
    },
  );
});
afterAll(async () => {
  await core.dispose();
  rmSync(repo, { recursive: true, force: true });
  rmSync(plain, { recursive: true, force: true });
});

async function call<T = unknown>(
  method: string,
  path: string,
  body?: unknown,
): Promise<{ status: number; body: T }> {
  const res = await core.api(path, {
    method,
    headers: body === undefined ? {} : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, body: (text ? JSON.parse(text) : null) as T };
}

describe("projects", () => {
  test("create, rename, set commands, list branches, delete", async () => {
    const created = await call<Project>("POST", "/api/projects", { path: repo });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({ path: repo, setupCommand: null, checkCommand: null });

    const patched = await call<Project>("PATCH", `/api/projects/${created.body.id}`, {
      expectedRevision: 0,
      name: "Renamed",
      setupCommand: "bun install",
      checkCommand: "bun test",
    });
    expect(patched.body).toMatchObject({
      name: "Renamed",
      setupCommand: "bun install",
      checkCommand: "bun test",
    });
    expect(
      (
        await call<Project>("PATCH", `/api/projects/${created.body.id}`, {
          checkCommand: null,
          expectedRevision: 1,
        })
      ).body.checkCommand,
    ).toBeNull();

    expect((await call("GET", `/api/projects/${created.body.id}/branches`)).body).toEqual({
      branches: ["main"],
      current: "main",
    });
    expect((await call("DELETE", `/api/projects/${created.body.id}`)).status).toBe(204);
    expect((await call<Project[]>("GET", "/api/projects")).body).toEqual([]);
  });

  test("a path is checked by the core's platform, so Windows paths reach it", () => {
    for (const path of ["C:\\Users\\me\\app", "C:/Users/me/app", "\\\\server\\share\\app"]) {
      expect(newProjectSchema.safeParse({ path }).success).toBe(true);
    }
    expect(newProjectSchema.safeParse({ path: "relative/dir" }).success).toBe(false);
  });

  test("setup and check commands are one line", async () => {
    const twoLines = "bun install\nbun run build";
    expect(
      (await call("POST", "/api/projects", { path: plain, setupCommand: twoLines })).status,
    ).toBe(400);
    const created = await call<Project>("POST", "/api/projects", { path: plain });
    expect(created.status).toBe(201);
    const patch = (body: Record<string, unknown>) =>
      call("PATCH", `/api/projects/${created.body.id}`, { ...body, expectedRevision: 0 });
    expect((await patch({ checkCommand: "bun test\r\nrm -rf x" })).status).toBe(400);
    expect((await patch({ checkCommand: "bun test\u2028more" })).status).toBe(400);
    expect((await patch({ checkCommand: "bun test" })).status).toBe(200);
    expect((await call("DELETE", `/api/projects/${created.body.id}`)).status).toBe(204);
  });

  test("a folder inside the data folder is not a project", async () => {
    const inside = join(core.config.dataDir, "worktrees", "someone-else");
    mkdirSync(inside, { recursive: true });
    const refused = await call<{ error: string }>("POST", "/api/projects", { path: inside });
    expect(refused.status).toBe(400);
    expect(refused.body.error).toContain("data folder");
    const root = await call("POST", "/api/projects", { path: core.config.dataDir });
    expect(root.status).toBe(400);
  });

  test("refuses paths that are not folders, duplicates, and bad bodies", async () => {
    const file = join(plain, "file.txt");
    writeFileSync(file, "x");
    expect((await call("POST", "/api/projects", { path: join(plain, "missing") })).status).toBe(
      400,
    );
    expect((await call("POST", "/api/projects", { path: file })).status).toBe(400);
    expect((await call("POST", "/api/projects", { path: "relative/dir" })).status).toBe(400);
    expect((await call("POST", "/api/projects", {})).status).toBe(400);
    const first = await call<Project>("POST", "/api/projects", { path: plain });
    expect(first.status).toBe(201);
    expect((await call("POST", "/api/projects", { path: `${plain}/` })).status).toBe(409);
    expect((await call("GET", `/api/projects/${first.body.id}/branches`)).body).toEqual({
      branches: [],
      current: null,
    });
    expect((await call("PATCH", `/api/projects/${newId()}`, { name: "x" })).status).toBe(404);
    expect((await call("PATCH", `/api/projects/${first.body.id}`, { name: 3 })).status).toBe(400);
    expect((await call("DELETE", `/api/projects/${newId()}`)).status).toBe(404);
    await call("DELETE", `/api/projects/${first.body.id}`);
  });
});

describe("agents and settings", () => {
  test("names are unique regardless of case; a colour is picked", async () => {
    const created = await call<Agent>("POST", "/api/agents", {
      name: "Builder",
      engineId: "fake",
      model: null,
      engineMode: null,
      autonomy: "free",
      instructions: "",
    });
    expect(created.status).toBe(201);
    expect(created.body.color).toBe("red");
    const clash = await call("POST", "/api/agents", { ...created.body, name: "builder" });
    expect(clash.status).toBe(409);
    expect((await call("POST", "/api/agents", { name: "" })).status).toBe(400);
    const other = await call<Agent>("POST", "/api/agents", {
      name: "Reviewer",
      engineId: "fake",
      model: null,
      engineMode: null,
      autonomy: "ask",
      instructions: "",
    });
    expect(other.body.color).toBe("orange");
    expect(
      (
        await call("PATCH", `/api/agents/${other.body.id}`, {
          name: "BUILDER",
          expectedRevision: other.body.revision,
        })
      ).status,
    ).toBe(409);
    expect(
      (
        await call<Agent>("PATCH", `/api/agents/${other.body.id}`, {
          instructions: "Be kind.",
          expectedRevision: other.body.revision,
        })
      ).body.instructions,
    ).toBe("Be kind.");
    expect((await call("PATCH", `/api/agents/${newId()}`, { name: "x" })).status).toBe(404);
    expect(
      (
        await call("DELETE", `/api/agents/${other.body.id}`, {
          expectedRevision: other.body.revision + 1,
        })
      ).status,
    ).toBe(204);
    expect(
      (
        await call("DELETE", `/api/agents/${other.body.id}`, {
          expectedRevision: other.body.revision + 1,
        })
      ).status,
    ).toBe(404);
  });

  test("only allow-listed settings, with valid values", async () => {
    expect((await call("GET", "/api/settings")).body).toEqual({ revision: 0 });
    expect((await call("PUT", "/api/settings/theme", { value: "dark" })).status).toBe(404);
    expect((await call("PUT", "/api/settings/defaultAgentId", { value: 3 })).status).toBe(400);
    expect((await call("PUT", "/api/settings/defaultAgentId", { value: newId() })).status).toBe(
      400,
    );
    expect((await call("PUT", "/api/settings/defaultAgentId", {})).status).toBe(400);
    const agents = (await call<Agent[]>("GET", "/api/agents")).body;
    const id = agents[0]?.id;
    expect(
      (await call("PUT", "/api/settings/defaultAgentId", { value: id, expectedRevision: 0 })).body,
    ).toEqual({
      revision: 1,
      defaultAgentId: id,
    });
    expect(
      (await call("PUT", "/api/settings/defaultAgentId", { value: null, expectedRevision: 1 }))
        .body,
    ).toEqual({
      revision: 2,
      defaultAgentId: null,
    });
  });
});

describe("tasks", () => {
  let project: Project;
  let agent: Agent;
  beforeAll(async () => {
    project = (await call<Project>("POST", "/api/projects", { path: repo })).body;
    agent = (
      await call<Agent>("POST", "/api/agents", {
        name: "Tasker",
        engineId: "fake",
        model: null,
        engineMode: null,
        autonomy: "free",
        instructions: "",
      })
    ).body;
  });

  test("the whole route set, happy path", async () => {
    const created = await call<Task>("POST", "/api/tasks", {
      projectId: project.id,
      agentId: agent.id,
      prompt: "Add a health check",
    });
    expect(created.status).toBe(201);
    const id = created.body.id;
    expect(created.body).toMatchObject({ title: "Add a health check", status: "todo" });
    expect((await call<Task>("PATCH", `/api/tasks/${id}`, { title: "Health" })).body.title).toBe(
      "Health",
    );

    const started = await call<Task>("POST", `/api/tasks/${id}/start`);
    expect(started.status).toBe(202);
    expect(started.body.status).toBe("working");
    let session = "";
    for (let i = 0; i < 200 && !session; i++) {
      await Bun.sleep(10);
      session =
        sessions.prompts.find((p) => p.input.text === "Add a health check")?.sessionId ?? "";
    }
    expect(session).not.toBe("");

    const sendRevision = getTask(core.db, id)?.revision;
    expect((await call("POST", `/api/tasks/${id}/send`, { text: "no revision" })).status).toBe(400);
    expect(
      (
        await call<Task>("POST", `/api/tasks/${id}/send`, {
          text: "and docs",
          expectedRevision: sendRevision,
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await call("POST", `/api/tasks/${id}/send`, {
          text: "duplicate",
          expectedRevision: sendRevision,
        })
      ).status,
    ).toBe(409);
    const page = await call<{ items: unknown[]; hasMore: boolean }>(
      "GET",
      `/api/tasks/${id}/items`,
    );
    expect(page.body).toEqual({ items: [], hasMore: false });
    const changes = await call<{ comparable: boolean }>("GET", `/api/tasks/${id}/changes`);
    expect(changes.body.comparable).toBe(true);

    // Stop means stop: the queued "and docs" is held, not started.
    expect((await call<Task>("POST", `/api/tasks/${id}/stop`)).body.status).toBe("review");
    expect(sessions.running(session)).toBeNull();
    expect((await call<Task>("GET", "/api/tasks")).body).toBeArray();
    expect(
      (
        await call<Task>("POST", `/api/tasks/${id}/done`, {
          expectedRevision: getTask(core.db, id)?.revision,
        })
      ).body.status,
    ).toBe("done");
    expect((await call<Task>("POST", `/api/tasks/${id}/archive`)).body.archivedAt).not.toBeNull();
    expect((await call("DELETE", `/api/tasks/${id}`)).status).toBe(204);
    expect((await call("GET", `/api/tasks/${id}/items`)).status).toBe(404);
  });

  test("continue refuses a stale displayed revision before resuming", async () => {
    const { body: task } = await call<Task>("POST", "/api/tasks", {
      projectId: project.id,
      agentId: agent.id,
      prompt: "Resume revision",
      isolation: "none",
    });
    const response = await core.api(`/api/tasks/${task.id}/continue`, {
      method: "POST",
      headers: { "If-Match": String(task.revision + 1) },
    });
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({
      error: "This changed since you opened it. Reload to see the latest.",
    });
    expect(getTask(core.db, task.id)?.status).toBe("todo");
    expect((await call("DELETE", `/api/tasks/${task.id}`)).status).toBe(204);
  });

  test("validation and state errors", async () => {
    const post = (body: unknown) => call("POST", "/api/tasks", body);
    expect((await post({ projectId: project.id })).status).toBe(400);
    expect((await post({ projectId: "not an id!", prompt: "x" })).status).toBe(400);
    expect((await post({ projectId: newId(), prompt: "x" })).status).toBe(404);
    expect((await post({ projectId: project.id, prompt: "x", baseRef: "nope" })).status).toBe(400);
    expect((await post({ projectId: project.id, prompt: "x", agentId: newId() })).status).toBe(404);

    // Two agents and no earlier task: the core cannot guess.
    expect((await post({ projectId: project.id, prompt: "Y" })).status).toBe(400);
    const task = (
      await call<Task>("POST", "/api/tasks", {
        projectId: project.id,
        prompt: "Y",
        agentId: agent.id,
      })
    ).body;
    const missing = newId();
    for (const [method, path] of [
      ["PATCH", `/api/tasks/${missing}`],
      ["DELETE", `/api/tasks/${missing}`],
      ["POST", `/api/tasks/${missing}/start`],
      ["POST", `/api/tasks/${missing}/continue`],
      ["POST", `/api/tasks/${missing}/send`],
      ["POST", `/api/tasks/${missing}/stop`],
      ["POST", `/api/tasks/${missing}/done`],
      ["POST", `/api/tasks/${missing}/archive`],
      ["GET", `/api/tasks/${missing}/items`],
      ["GET", `/api/tasks/${missing}/changes`],
    ] as const) {
      const res = await call(
        method,
        path,
        method === "GET" || method === "DELETE" ? undefined : {},
      );
      expect([path, res.status]).toEqual([path, 404]);
    }
    expect((await call("PATCH", `/api/tasks/${task.id}`, { title: "" })).status).toBe(400);
    expect((await call("POST", `/api/tasks/${task.id}/send`, { text: "" })).status).toBe(400);
    // A message is text: a hidden character is refused before the task's state is looked at.
    const hidden = await call<{ error: string }>("POST", `/api/tasks/${task.id}/send`, {
      text: "ship it\u202e",
    });
    expect(hidden.status).toBe(400);
    expect(hidden.body.error).toContain("Remove the invisible character U+202E");
    expect(
      (
        await call("POST", `/api/tasks/${task.id}/send`, {
          text: "hi",
          expectedRevision: task.revision,
        })
      ).status,
    ).toBe(409);
    expect((await call("POST", `/api/tasks/${task.id}/stop`)).status).toBe(409);
    expect((await call("POST", `/api/tasks/${task.id}/continue`)).status).toBe(409);
    expect((await call("GET", `/api/tasks/${task.id}/items?limit=0`)).status).toBe(400);
    expect((await call("DELETE", `/api/projects/${project.id}`)).status).toBe(409);
  });
});

test("provider recovery settings reject stale or missing revisions without overwriting", async () => {
  const { body: current } = await call<{ revision: number }>("GET", "/api/settings");
  const value = { enabled: false, delaySeconds: 45, revision: 0 };
  expect((await call("PUT", "/api/settings/providerResume", { value })).status).toBe(400);
  expect(
    (
      await call("PUT", "/api/settings/providerResume", {
        value,
        expectedRevision: current.revision,
      })
    ).status,
  ).toBe(200);
  expect(
    (
      await call("PUT", "/api/settings/providerResume", {
        value: { ...value, enabled: true },
        expectedRevision: current.revision,
      })
    ).status,
  ).toBe(409);
  const settings = await call<{ providerResume: typeof value }>("GET", "/api/settings");
  expect(settings.body.providerResume).toEqual({ ...value, revision: current.revision + 1 });
  expect(
    (
      await call("PUT", "/api/settings/providerResume", {
        value: { ...value, delaySeconds: 0 },
        expectedRevision: current.revision + 1,
      })
    ).status,
  ).toBe(400);
});
