import { afterEach, expect, setDefaultTimeout, spyOn, test } from "bun:test";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ProjectConfigView } from "@shared/config";
import type { Agent, Assembly, Project, Task } from "@shared/contracts";
import { newId } from "@shared/ids";
import { openDatabase } from "../db/db";
import { getTask, getTaskSession, listItems, listTasks } from "../db/rows";
import { fakeEngine, fakeExecEngine } from "../engines/registry";
import * as gitBranch from "../git/branch";
import type { ServiceContext } from "../main";
import { createFakeSessions } from "../tasks/fake-sessions";
import { startTestCore } from "../testing";
import { gitOk, headOf } from "../workspaces/git";
import { bunLine, commitAll, makeRepo, writeFiles } from "../workspaces/test-repo";
import { currentBranch, landingCommit, treeOf } from "./git";
import { assemblyStore } from "./store";
import { assemblyTestTimeout } from "./testing";

setDefaultTimeout(assemblyTestTimeout());

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

test("assembly edits require the revision the user reviewed and reject stale edits atomically", async () => {
  const h = await harness();
  const assembly = await h.create();
  const path = `/api/assemblies/${assembly.taskId}`;
  await h.call("PATCH", path, { contract: "Missing consent" }, 400);
  const changed = await h.call<Assembly>("PATCH", path, {
    expectedRevision: assembly.revision,
    contract: "Reviewed change",
  });
  expect(changed.revision).toBeGreaterThan(assembly.revision);
  const stale = await h.call<{ error: string }>(
    "PATCH",
    path,
    {
      expectedRevision: assembly.revision,
      contract: "Stale overwrite",
      paused: true,
      checksMode: "none",
    },
    409,
  );
  expect(stale.error).toBe("This changed since you opened it. Reload to see the latest.");
  const current = await h.call<Assembly>("GET", path);
  expect(current.contract).toBe("Reviewed change");
  expect(current.paused).toBe(false);
  expect(current.checksMode).toBe("combined");
});

test("dependencies, Exclude and Update from base reject missing or stale consent without writes", async () => {
  const h = await harness();
  const assembly = await h.create();
  const [a, b] = assembly.parts;
  if (!a || !b) throw new Error("Missing parts");
  const root = `/api/assemblies/${assembly.taskId}`;
  const changed = await h.call<Assembly>("PATCH", `${root}/parts/${b.taskId}`, {
    dependsOn: [],
    expectedRevision: assembly.revision,
  });
  const before = h.consentState();
  const requests = [
    { method: "PATCH", path: `${root}/parts/${b.taskId}`, body: { dependsOn: [a.taskId] } },
    { method: "POST", path: `${root}/parts/${a.taskId}/exclude`, body: {} },
    { method: "POST", path: `${root}/update-base`, body: { expectedTip: changed.verifiedTip } },
  ];
  for (const request of requests) {
    await h.call(request.method, request.path, request.body, 400);
    await h.call(
      request.method,
      request.path,
      {
        ...request.body,
        expectedRevision: assembly.revision,
      },
      409,
    );
    expect(h.consentState()).toEqual(before);
  }
  await h.call(
    "POST",
    `${root}/update-base`,
    {
      expectedRevision: changed.revision,
      expectedTip: "wrong-tip",
    },
    409,
  );
  expect(h.consentState()).toEqual(before);
});

test("both Finish ways require the verified tip the user reviewed", async () => {
  const h = await harness();
  const assembly = await h.create();
  const path = `/api/assemblies/${assembly.taskId}/finish`;
  for (const way of ["merge", "pull_request"]) {
    await h.call("POST", path, { way }, 400);
    const rejected = await h.call<{ error: string }>(
      "POST",
      path,
      {
        way,
        expectedTip: "a".repeat(40),
      },
      409,
    );
    expect(rejected.error).toContain("changed");
  }
  expect(await headOf(h.repo)).toBe(assembly.verifiedTip);
});

test("PR Finish delegates the reviewed draft and base to git and returns current Task metadata", async () => {
  const h = await harness();
  const assembly = await h.create();
  for (const part of assembly.parts)
    await h.core.services.assemblies.exclude(assembly.taskId, part.taskId, {
      expectedRevision: h.core.services.assemblies.get(assembly.taskId).revision,
    });
  const draft = spyOn(h.core.services.git, "draft").mockResolvedValue({
    title: "Git draft",
    body: "Git body",
    base: "main",
  });
  const open = spyOn(h.core.services.git, "openPullRequest").mockImplementation(async (id) =>
    h.core.services.tasks.setGit(id, {
      git: {
        state: "pr_open",
        uncommitted: 0,
        unpushed: 0,
        behind: 0,
        pushed: true,
        remote: { host: "github.com", provider: "github" },
      },
      pullRequest: {
        provider: "github",
        number: 23,
        url: "https://github.com/test/app/pull/23",
        repo: "test/app",
        base: "main",
        title: "Reviewed title",
        state: "open",
      },
    }),
  );
  try {
    const result = await h.call<Task>("POST", `/api/assemblies/${assembly.taskId}/finish`, {
      way: "pull_request",
      expectedTip: assembly.verifiedTip,
      title: "Reviewed title",
      body: "Reviewed body",
    });
    expect(open).toHaveBeenCalledWith(assembly.taskId, {
      expectedRevision: result.revision,
      base: "main",
      title: "Reviewed title",
      body: "Reviewed body",
    });
    expect(result.pullRequest?.number).toBe(23);
    expect(result.git?.state).toBe("pr_open");
    expect(result.status).toBe("review");
    expect(await headOf(h.repo)).toBe(assembly.verifiedTip);
  } finally {
    draft.mockRestore();
    open.mockRestore();
  }
});

async function harness(realSessions = false) {
  const repo = await makeRepo();
  const core = await startTestCore(
    {},
    {
      engines: [fakeEngine(), fakeExecEngine("codex")],
      ...(!realSessions
        ? {
            sessions: (ctx: ServiceContext) => createFakeSessions(ctx.db, ctx.bus),
          }
        : {}),
    },
  );
  cleanups.push(async () => {
    await core.dispose();
    rmSync(repo, { recursive: true, force: true });
  });
  async function call<T>(method: string, path: string, body?: unknown, status = 200): Promise<T> {
    const response = await core.api(path, {
      method,
      ...(body === undefined
        ? {}
        : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
    });
    const text = await response.text();
    expect(response.status, text).toBe(status);
    return (text ? JSON.parse(text) : null) as T;
  }
  const project = await call<Project>("POST", "/api/projects", { path: repo }, 201);
  const agent = await call<Agent>(
    "POST",
    "/api/agents",
    { name: "Builder", engineId: "fake", autonomy: "free" },
    201,
  );
  const source = await call<Task>(
    "POST",
    "/api/tasks",
    { projectId: project.id, agentId: agent.id, title: "A feature", prompt: "Build it" },
    201,
  );
  const create = (extra: Record<string, unknown> = {}) =>
    call<Assembly>(
      "POST",
      "/api/assemblies",
      {
        sourceTaskId: source.id,
        contract: "API owns the routes",
        parts: [
          { ref: "api", title: "API", prompt: "Build API" },
          { ref: "ui", prompt: "Build UI", dependsOn: ["api"] },
        ],
        ...extra,
      },
      201,
    );
  // Keep the no-write assertion across every table; only live git display may change.
  const consentState = () =>
    core.db
      .query<{ name: string }, []>(
        "SELECT name FROM sqlite_schema WHERE type='table' ORDER BY name",
      )
      .all()
      .map(({ name }) => ({
        name,
        rows: core.db
          .query<Record<string, unknown>, []>(
            `SELECT * FROM "${name.replaceAll('"', '""')}" ORDER BY rowid`,
          )
          .all()
          .map((row) => {
            if (name !== "tasks") return row;
            const { git: _git, pull_request: _pullRequest, ...task } = row;
            return task;
          }),
      }));
  return { core, repo, project, agent, source, call, create, consentState };
}

test("creation keeps the source and makes a detached card, private part workspaces and a room", async () => {
  const h = await harness();
  const assembly = await h.create();
  expect(getTask(h.core.db, h.source.id)).toEqual(h.source);
  expect(assembly.integrationBranch).toMatch(/^vataha\/[a-z0-9]{6}-a-feature$/);
  expect(await currentBranch(assembly.folder)).toBeNull();
  expect(await headOf(assembly.folder)).toBe(assembly.verifiedTip);
  expect(assembly.tipCheck.status).toBe("none");
  const card = getTask(h.core.db, assembly.taskId);
  expect(card?.agentId).toBeNull();
  expect(h.core.services.rooms.get(card?.roomId ?? "").members.map((m) => m.taskId)).toEqual(
    assembly.parts.map((p) => p.taskId),
  );
  const first = assembly.parts[0];
  const second = assembly.parts[1];
  if (!first || !second) throw new Error("Missing parts");
  expect(second.waitingFor).toEqual([first.taskId]);
  expect(assembly.parts.every((p) => getTask(h.core.db, p.taskId)?.worktreePath === null)).toBe(
    true,
  );
  await h.call("POST", `/api/tasks/${assembly.taskId}/start`, {}, 409);
  await h.call("POST", `/api/tasks/${second?.taskId}/start`, {}, 409);
  expect(await h.call<Assembly[]>("GET", "/api/assemblies")).toEqual([assembly]);
});

test("a red base is checked once and holds all parts until checks_mode changes", async () => {
  const h = await harness();
  const flag = join(h.core.config.dataDir, "flag");
  const count = join(h.core.config.dataDir, "runs");
  const script = join(h.core.config.dataDir, "base-check.cjs");
  writeFileSync(flag, "fail");
  writeFileSync(
    script,
    `const fs = require('node:fs'); const count = ${JSON.stringify(count)}; fs.writeFileSync(count, String(fs.existsSync(count) ? Number(fs.readFileSync(count)) + 1 : 1)); process.exit(fs.readFileSync(${JSON.stringify(flag)}, 'utf8') === 'pass' ? 0 : 1);`,
  );
  await h.call("PATCH", `/api/projects/${h.project.id}`, {
    expectedRevision: (
      await h.call<ProjectConfigView>("GET", `/api/projects/${h.project.id}/config`)
    ).revision,
    checkCommand: `"${process.execPath}" "${script}"`,
  });
  const assembly = await h.create({ start: true });
  expect(readFileSync(count, "utf8")).toBe("1");
  expect(assembly.tipCheck.status).toBe("failed");
  expect(getTask(h.core.db, assembly.taskId)?.attention?.detail).toContain("already fail on main");
  expect(assembly.parts.every((p) => getTask(h.core.db, p.taskId)?.worktreePath === null)).toBe(
    true,
  );
  await h.call("POST", `/api/tasks/${assembly.parts[0]?.taskId}/start`, {}, 409);
  const started = await h.call<Assembly>("PATCH", `/api/assemblies/${assembly.taskId}`, {
    expectedRevision: assembly.revision,
    checksMode: "none",
  });
  expect(started.tipCheck.status).toBe("none");
  expect(getTask(h.core.db, assembly.parts[0]?.taskId ?? "")?.status).toBe("working");
  expect(getTask(h.core.db, assembly.parts[1]?.taskId ?? "")?.worktreePath).toBeNull();
});

test("creation copies files and runs setup before checking the detached integration folder", async () => {
  const h = await harness();
  writeFiles(h.repo, { ".gitignore": "ready.txt\n" });
  await commitAll(h.repo, "Ignore setup output");
  writeFiles(h.repo, { "local-config.txt": "pass" });
  await h.call("PUT", `/api/projects/${h.project.id}/config`, {
    expectedRevision: (
      await h.call<ProjectConfigView>("GET", `/api/projects/${h.project.id}/config`)
    ).revision,
    copyFiles: ["local-config.txt"],
    setupCommand: bunLine("require('node:fs').writeFileSync('ready.txt', 'ready')"),
    checkCommand: bunLine(
      "const fs = require('node:fs'); process.exit(fs.existsSync('ready.txt') && fs.readFileSync('local-config.txt', 'utf8') === 'pass' ? 0 : 1)",
    ),
  });
  const assembly = await h.create();
  expect(assembly.tipCheck.status).toBe("passed");
  expect(readFileSync(join(assembly.folder, "local-config.txt"), "utf8")).toBe("pass");
  expect(await currentBranch(assembly.folder)).toBeNull();
  expect(await gitOk(h.repo, ["ls-tree", "-r", "--name-only", assembly.verifiedTip])).not.toContain(
    "local-config.txt",
  );
});

test("core startup dispatches held input once without an extra Continue prompt", async () => {
  const h = await harness(true);
  const assembly = await h.create({
    start: true,
    parts: [{ ref: "a", prompt: "echo-prompt" }],
  });
  const partId = assembly.parts[0]?.taskId ?? "";
  await until(() => getTask(h.core.db, partId)?.status === "review");
  await h.core.services.assemblies.idle();
  const session = getTaskSession(h.core.db, partId);
  if (!session) throw new Error("Missing session");
  await h.core.stop();
  cleanups.pop();
  cleanups.push(async () => {
    rmSync(h.core.config.dataDir, { recursive: true, force: true });
    rmSync(h.repo, { recursive: true, force: true });
  });
  const db = openDatabase(h.core.config.dataDir);
  const texts = ["echo-prompt\nFIRST_RECOVERED", "echo-prompt\nSECOND_RECOVERED"];
  try {
    db.query("UPDATE tasks SET status='working',attention=NULL WHERE id=?1").run(partId);
    for (const text of texts)
      db.query(
        "INSERT INTO session_prompts(session_id,input,dispatch_id,held) VALUES (?1,?2,?3,0)",
      ).run(session.id, JSON.stringify({ text, shown: null, origin: "landing" }), newId());
  } finally {
    db.close();
  }
  const restarted = await startTestCore({ dataDir: h.core.config.dataDir });
  cleanups.push(() => restarted.stop());
  await until(() => getTask(restarted.db, partId)?.status === "review");
  const turns = restarted.db.query("SELECT id FROM turns WHERE session_id=?1").all(session.id);
  expect(turns).toHaveLength(3);
  const replies = listItems(restarted.db, session.id, { limit: 100 })
    .items.filter((item) => item.kind === "agent_message")
    .map((item) => item.text);
  for (const text of texts) expect(replies.filter((reply) => reply.includes(text))).toHaveLength(1);
  expect(restarted.services.sessions.queuedTexts(session.id)).toEqual([]);
  expect(restarted.db.query("SELECT id FROM session_prompts").all()).toEqual([]);
}, 20_000);

test("core startup reopens the database and completes a landing interrupted after CAS", async () => {
  const h = await harness();
  const assembly = await h.create();
  const partId = assembly.parts[0]?.taskId ?? "";
  await h.core.services.tasks.start(partId);
  await h.core.services.tasks.stop(partId);
  await h.core.services.assemblies.idle();
  const part = getTask(h.core.db, partId);
  if (!part?.worktreePath) throw new Error("The part did not start");
  writeFiles(part.worktreePath, { "api.ts": "new API\n" });
  const head = await commitAll(part.worktreePath, "New API");
  const tip = await landingCommit(
    h.repo,
    await treeOf(h.repo, head),
    [assembly.verifiedTip, head],
    "Land API",
    join(h.core.config.dataDir, "no-hooks"),
  );
  const store = assemblyStore(h.core.db);
  const landing = store.enqueue(assembly.taskId, part);
  store.saveLanding(landing.id, {
    status: "running",
    tipBefore: assembly.verifiedTip,
    partHead: head,
    tipAfter: tip,
    files: ["api.ts"],
    startedAt: Date.now(),
  });
  store.saveProgress(landing.id, { checkStatus: "none", finalizedAt: null, baseSha: null });
  await gitOk(h.repo, [
    "update-ref",
    `refs/heads/${assembly.integrationBranch}`,
    tip,
    assembly.verifiedTip,
  ]);
  await h.core.stop();
  const restarted = await startTestCore(
    { dataDir: h.core.config.dataDir },
    { sessions: (ctx) => createFakeSessions(ctx.db, ctx.bus) },
  );
  cleanups.push(() => restarted.dispose());
  await restarted.services.assemblies.idle();
  const recovered = restarted.services.assemblies.get(assembly.taskId);
  expect(recovered.verifiedTip).toBe(tip);
  expect(recovered.parts.find((p) => p.taskId === partId)?.landedSha).toBe(head);
  expect(await headOf(recovered.folder)).toBe(tip);
  expect(await currentBranch(recovered.folder)).toBeNull();
  const dependent = getTask(restarted.db, assembly.parts[1]?.taskId ?? "");
  expect(dependent?.status).toBe("working");
  expect(dependent?.baseSha).toBe(tip);
  expect(
    restarted.services.rooms
      .messages(getTask(restarted.db, assembly.taskId)?.roomId ?? "", { limit: 100 })
      .messages.filter((m) => m.text.includes("API landed")),
  ).toHaveLength(1);
});

test("creation refuses nonlocal bases and dependency cycles before making a card", async () => {
  const h = await harness();
  await gitOk(h.repo, ["tag", "release"]);
  for (const baseBranch of [
    "HEAD",
    "release",
    "origin/main",
    "missing",
    "main~0",
    "main^{commit}",
  ]) {
    await h.call(
      "POST",
      "/api/assemblies",
      { sourceTaskId: h.source.id, baseBranch, parts: [{ ref: "a", prompt: "A" }] },
      409,
    );
  }
  await gitOk(h.repo, ["checkout", "--detach"]);
  await h.call(
    "POST",
    "/api/assemblies",
    { sourceTaskId: h.source.id, parts: [{ ref: "a", prompt: "A" }] },
    409,
  );
  await h.call(
    "POST",
    "/api/assemblies",
    {
      sourceTaskId: h.source.id,
      parts: [
        { ref: "a", prompt: "A", dependsOn: ["b"] },
        { ref: "b", prompt: "B", dependsOn: ["a"] },
      ],
    },
    400,
  );
  expect(listTasks(h.core.db)).toEqual([h.source]);
});

test("approved action routes expose dependencies, pause, pagination and the git service refusal", async () => {
  const h = await harness();
  const a = await h.create();
  await h.call("PATCH", `/api/assemblies/${a.taskId}`, {
    expectedRevision: a.revision,
    paused: true,
    contract: "New contract",
  });
  await h.call("POST", `/api/assemblies/${a.taskId}/update-base`, {
    expectedRevision: h.core.services.assemblies.get(a.taskId).revision,
    expectedTip: a.verifiedTip,
  });
  const page = await h.call<{ landings: { status: string }[] }>(
    "GET",
    `/api/assemblies/${a.taskId}/landings?limit=1`,
  );
  expect(page.landings[0]?.status).toBe("queued");
  await h.call("PATCH", `/api/assemblies/${a.taskId}/parts/${a.parts[1]?.taskId}`, {
    dependsOn: [],
    expectedRevision: h.core.services.assemblies.get(a.taskId).revision,
  });
  for (const p of a.parts)
    await h.call("POST", `/api/assemblies/${a.taskId}/parts/${p.taskId}/exclude`, {
      expectedRevision: h.core.services.assemblies.get(a.taskId).revision,
    });
  await h.call("PATCH", `/api/assemblies/${a.taskId}`, {
    expectedRevision: h.core.services.assemblies.get(a.taskId).revision,
    paused: false,
  });
  await h.core.services.assemblies.idle();
  const result = await h.call<{ error: string }>(
    "POST",
    `/api/assemblies/${a.taskId}/finish`,
    { way: "pull_request", expectedTip: h.core.services.assemblies.get(a.taskId).verifiedTip },
    409,
  );
  expect(result.error).toContain("no remote named origin");
  await h.call("DELETE", `/api/tasks/${a.taskId}?force=true`, undefined, 204);
  expect(await h.call("GET", "/api/assemblies")).toEqual([]);
  expect(getTask(h.core.db, h.source.id)?.archivedAt).toBeNull();
});

async function until(ready: () => boolean): Promise<void> {
  const deadline = Date.now() + 10_000;
  while (!ready()) {
    if (Date.now() >= deadline) throw new Error("The fake engine or landing did not settle");
    await Bun.sleep(10);
  }
}

test("read-only command-line agents are refused as parts before creating anything", async () => {
  const h = await harness();
  const reader = await h.call<Agent>(
    "POST",
    "/api/agents",
    { name: "Reader", engineId: "fake-codex", autonomy: "ask" },
    201,
  );
  const result = await h.call<{ error: string }>(
    "POST",
    "/api/assemblies",
    { sourceTaskId: h.source.id, parts: [{ ref: "a", agentId: reader.id, prompt: "A" }] },
    409,
  );
  expect(result.error).toContain("read-only");
  expect(listTasks(h.core.db)).toEqual([h.source]);
});

test("parts require a commit-capable agent, even when workspace editing is allowed", async () => {
  const h = await harness();
  const agent = await h.call<Agent>(
    "POST",
    "/api/agents",
    { name: "Editor", engineId: "fake-codex", autonomy: "workspace" },
    201,
  );
  const result = await h.call<{ error: string }>(
    "POST",
    "/api/assemblies",
    { sourceTaskId: h.source.id, parts: [{ ref: "a", agentId: agent.id, prompt: "A" }] },
    409,
  );
  expect(result.error).toContain("commit");
  expect(listTasks(h.core.db)).toEqual([h.source]);
});

test("a part refuses an agent changed to read-only after assembly creation", async () => {
  const h = await harness();
  const agent = await h.call<Agent>(
    "POST",
    "/api/agents",
    { name: "Writer", engineId: "fake-codex", autonomy: "free" },
    201,
  );
  const assembly = await h.create({ parts: [{ ref: "a", agentId: agent.id, prompt: "A" }] });
  await h.call("PATCH", `/api/agents/${agent.id}`, {
    autonomy: "ask",
    expectedRevision: agent.revision,
  });
  const partId = assembly.parts[0]?.taskId ?? "";
  const result = await h.call<{ error: string }>("POST", `/api/tasks/${partId}/start`, {}, 409);
  expect(result.error).toContain("read-only");
  expect(getTask(h.core.db, partId)?.worktreePath).toBeNull();
});

test("the real prompt queue holds during landing and carries contract changes without room wakes", async () => {
  const h = await harness(true);
  // A part can be idle before the card's background Git read finishes.
  const releaseCard = Promise.withResolvers<void>();
  let readingCard = false;
  const readBranch = gitBranch.readBranch;
  const delayedCard = spyOn(gitBranch, "readBranch").mockImplementation(async (...args) => {
    if (args[1].endsWith("-a-feature")) {
      readingCard = true;
      await releaseCard.promise;
    }
    return readBranch(...args);
  });
  cleanups.push(async () => {
    releaseCard.resolve();
    delayedCard.mockRestore();
  });
  const assembly = await h.create({
    start: true,
    parts: [{ ref: "a", title: "API", prompt: "echo-prompt" }],
  });
  const partId = assembly.parts[0]?.taskId ?? "";
  await until(
    () =>
      getTask(h.core.db, partId)?.status === "review" && !h.core.services.tasks.isActive(partId),
  );
  await h.core.services.assemblies.idle();
  const session = getTaskSession(h.core.db, partId);
  const part = getTask(h.core.db, partId);
  if (!session || !part?.worktreePath) throw new Error("The part did not start");
  const answers = () =>
    listItems(h.core.db, session.id, { limit: 200 }).items.flatMap((i) =>
      i.kind === "agent_message" ? [i.text] : [],
    );
  expect(answers().join("\n")).toContain("API owns the routes");
  expect(answers().join("\n")).toContain("only when you are told to");
  const flag = join(h.core.config.dataDir, "landing-flag");
  const entered = join(h.core.config.dataDir, "landing-entered");
  const script = join(h.core.config.dataDir, "landing-check.cjs");
  writeFileSync(flag, "wait");
  writeFileSync(
    script,
    `const fs = require('node:fs'); fs.writeFileSync(${JSON.stringify(entered)}, 'yes'); const check = () => { if (fs.readFileSync(${JSON.stringify(flag)}, 'utf8') === 'pass') process.exit(0); setTimeout(check, 10); }; check();`,
  );
  await h.call("PATCH", `/api/projects/${h.project.id}`, {
    expectedRevision: (
      await h.call<ProjectConfigView>("GET", `/api/projects/${h.project.id}/config`)
    ).revision,
    checkCommand: `"${process.execPath}" "${script}"`,
  });
  writeFiles(part.worktreePath, { "api.ts": "export const value = 1;\n" });
  const head = await commitAll(part.worktreePath, "API work");
  await h.core.services.git.refresh(partId);
  await until(() => readingCard);
  const beforeRefresh = h.core.services.assemblies.get(assembly.taskId);
  expect(getTask(h.core.db, assembly.taskId)?.git).toBeNull();
  releaseCard.resolve();
  await h.core.services.git.refresh(assembly.taskId);
  expect(getTask(h.core.db, assembly.taskId)?.git).not.toBeNull();
  expect(h.core.services.assemblies.get(assembly.taskId).revision).toBe(beforeRefresh.revision);
  await h.call("POST", `/api/assemblies/${assembly.taskId}/parts/${partId}/land`, {
    expectedRevision: beforeRefresh.revision,
    expectedTip: beforeRefresh.verifiedTip,
  });
  await until(() => existsSync(entered));
  const before = answers().length;
  await h.call("PATCH", `/api/assemblies/${assembly.taskId}`, {
    expectedRevision: h.core.services.assemblies.get(assembly.taskId).revision,
    contract: "API owns routes and validation",
  });
  await h.call("POST", `/api/tasks/${partId}/send`, {
    text: "echo-prompt",
    expectedRevision: getTask(h.core.db, partId)?.revision,
  });
  expect(
    listItems(h.core.db, session.id, { limit: 200 }).items.some(
      (i) => i.kind === "user_message" && i.queued,
    ),
  ).toBe(true);
  expect(answers()).toHaveLength(before);
  writeFileSync(flag, "pass");
  await until(() => answers().length > before && getTask(h.core.db, partId)?.status === "review");
  expect(h.core.services.assemblies.get(assembly.taskId).parts[0]?.landedSha).toBe(head);
  expect(answers().at(-1)).toContain("API owns routes and validation");
  const wakes = h.core.db.query<{ n: number }, []>("SELECT COUNT(*) AS n FROM room_wakes").get()?.n;
  expect(wakes).toBe(0);
  const seen = answers().length;
  await h.call("POST", `/api/tasks/${partId}/send`, {
    text: "echo-prompt",
    expectedRevision: getTask(h.core.db, partId)?.revision,
  });
  await until(() => answers().length > seen && getTask(h.core.db, partId)?.status === "review");
  expect(answers().at(-1)).not.toContain("contract for this change was updated");
}, 20_000);

test("the setup chat lists assembly parts with their parent card", async () => {
  const h = await harness();
  const a = await h.create();
  const session = h.core.services.sessions.create({
    kind: "setup",
    taskId: null,
    engineId: "fake",
    cwd: h.repo,
    model: null,
    engineMode: null,
    autonomy: "ask",
    role: "setup",
    preamble: null,
  });
  const context = { session, task: null, signal: new AbortController().signal };
  const tool = h.core.services.mcpTools
    .toolsFor("setup", context)
    .find((t) => t.name === "list_tasks");
  if (!tool) throw new Error("The setup tool is missing");
  const listed = await tool.run(tool.input.parse({}), context);
  for (const part of a.parts) expect(listed).toContain(part.taskId);
  expect(listed).toContain(`"parentTaskId":"${a.taskId}"`);
  expect(listed).toContain(h.source.id);
});

for (const action of ["delete", "archive", "refused delete"] as const) {
  test(`${action} during a landing holds queued prompts until the action settles`, async () => {
    const h = await harness(true);
    const assembly = await h.create({ start: true, parts: [{ ref: "a", prompt: "echo-prompt" }] });
    const partId = assembly.parts[0]?.taskId ?? "";
    await until(
      () =>
        getTask(h.core.db, partId)?.status === "review" && !h.core.services.tasks.isActive(partId),
    );
    await h.core.services.assemblies.idle();
    const task = getTask(h.core.db, partId);
    const session = getTaskSession(h.core.db, partId);
    if (!task?.worktreePath || !session) throw new Error("The part did not start");
    const flag = join(h.core.config.dataDir, "delete-check-flag");
    const entered = join(h.core.config.dataDir, "delete-check-entered");
    const script = join(h.core.config.dataDir, "delete-check.cjs");
    writeFileSync(flag, "wait");
    writeFileSync(
      script,
      `const fs=require('node:fs'); fs.writeFileSync(${JSON.stringify(entered)}, 'yes'); setInterval(() => { if(fs.readFileSync(${JSON.stringify(flag)}, 'utf8') === 'pass') process.exit(0) }, 10)`,
    );
    await h.call("PATCH", `/api/projects/${h.project.id}`, {
      expectedRevision: (
        await h.call<ProjectConfigView>("GET", `/api/projects/${h.project.id}/config`)
      ).revision,
      checkCommand: `"${process.execPath}" "${script}"`,
    });
    writeFiles(task.worktreePath, { "new.ts": "new\n" });
    await commitAll(task.worktreePath, "New work");
    await h.core.services.git.refresh(partId);
    await h.core.services.assemblies.land(assembly.taskId, partId, {
      expectedRevision: h.core.services.assemblies.get(assembly.taskId).revision,
      expectedTip: h.core.services.assemblies.get(assembly.taskId).verifiedTip,
    });
    await until(() => existsSync(entered));
    let newTurns = 0;
    const off = h.core.bus.on("turn.updated", ({ turn }) => {
      if (turn.sessionId === session.id && turn.status === "running") newTurns++;
    });
    try {
      await h.core.services.tasks.send(partId, "echo-prompt");
      const change =
        action === "archive"
          ? h.core.services.tasks.archive(partId)
          : h.core.services.tasks.remove(action === "delete" ? partId : assembly.taskId);
      writeFileSync(flag, "pass");
      if (action === "refused delete") {
        await expect(change).rejects.toMatchObject({ status: 409 });
        await until(() => newTurns === 1);
        expect(getTask(h.core.db, partId)).not.toBeNull();
      } else {
        await change;
        expect(newTurns).toBe(0);
        if (action === "delete") expect(getTask(h.core.db, partId)).toBeNull();
        else expect(getTask(h.core.db, partId)?.archivedAt).not.toBeNull();
      }
    } finally {
      off();
      writeFileSync(flag, "pass");
    }
  }, 20_000);
}

for (const action of ["land", "reland", "adopt-branch", "start-anyway"] as const) {
  test(`${action} rejects the stale snapshot without changing consent state`, async () => {
    const h = await harness();
    const assembly = await h.create({
      start: false,
      parts: [
        { ref: "a", prompt: "A" },
        { ref: "b", prompt: "B" },
        { ref: "c", prompt: "C", dependsOn: ["a", "b"] },
      ],
    });
    const [a, b, c] = assembly.parts;
    if (!a || !b || !c) throw new Error("Missing parts");
    const root = `/api/assemblies/${assembly.taskId}`;
    let partId = a.taskId;
    if (action === "start-anyway") {
      partId = c.taskId;
      await h.core.services.assemblies.exclude(assembly.taskId, a.taskId, {
        expectedRevision: h.core.services.assemblies.get(assembly.taskId).revision,
      });
    } else {
      await h.core.services.tasks.ensureWorkspace(partId);
      const task = getTask(h.core.db, partId);
      if (!task?.worktreePath) throw new Error("Missing workspace");
      writeFiles(task.worktreePath, { "part.txt": "part\n" });
      await commitAll(task.worktreePath, "Part work");
      if (action === "adopt-branch")
        await gitOk(task.worktreePath, ["switch", "-c", "reviewed-branch"]);
    }
    await h.core.services.assemblies.idle();
    const reviewed = h.core.services.assemblies.get(assembly.taskId);
    const task = getTask(h.core.db, partId);
    const body = {
      expectedRevision: reviewed.revision,
      expectedTip: reviewed.verifiedTip,
      ...(action === "adopt-branch"
        ? { expectedBranch: "reviewed-branch", partHead: await headOf(task?.worktreePath ?? "") }
        : {}),
    };
    if (action === "start-anyway")
      await h.core.services.assemblies.exclude(assembly.taskId, b.taskId, {
        expectedRevision: h.core.services.assemblies.get(assembly.taskId).revision,
      });
    else
      await h.core.services.assemblies.update(assembly.taskId, {
        expectedRevision: h.core.services.assemblies.get(assembly.taskId).revision,
        contract: "Changed after review",
      });
    await h.core.services.assemblies.idle();
    const before = h.consentState();
    await h.call("POST", `${root}/parts/${partId}/${action}`, body, 409);
    expect(h.consentState()).toEqual(before);
    await h.call("POST", `${root}/parts/${partId}/${action}`, {}, 400);
    expect(h.consentState()).toEqual(before);
  });
}
