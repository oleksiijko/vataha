import { afterAll, describe, expect, test } from "bun:test";
import { rmSync } from "node:fs";
import { join } from "node:path";
import {
  type Agent,
  advisorViewSchema,
  agentRecordSchema,
  agentSchema,
  applyTipResultSchema,
  dismissTipResultSchema,
  type Project,
  type Task,
} from "@shared/contracts";
import { newId } from "@shared/ids";
import * as L from "@shared/limits";
import { z } from "zod";
import { createBus } from "../bus";
import { type Db, openDatabase } from "../db/db";
import { getAgent, getSetting } from "../db/rows";
import { HttpError } from "../http/server";
import { makeTempDir, startTestCore, type TestCore } from "../testing";
import { gitOk } from "../workspaces/git";
import { bunLine, makeRepo, writeFiles } from "../workspaces/test-repo";
import { createAdvisor, DISMISSED_SETTING } from "./advisor";
import { DAY, HOUR, MINUTE, NOW, seeder } from "./test-kit";

const dirs: string[] = [];
const dbs: Db[] = [];
afterAll(() => {
  for (const db of dbs) db.close();
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

function freshDb(): Db {
  const dir = makeTempDir();
  dirs.push(dir);
  const db = openDatabase(dir);
  dbs.push(db);
  return db;
}

/** The HTTP status a call fails with, or 200 when it does not fail. */
async function statusOf(call: () => unknown): Promise<number> {
  try {
    await call();
    return 200;
  } catch (error) {
    if (error instanceof HttpError) return error.status;
    throw error;
  }
}

/**
 * An "Ask first" agent with a clean record ending `at`: enough finished tasks and allowed
 * permission requests for `earned_autonomy`.
 */
function seedCleanRecord(
  seed: ReturnType<typeof seeder>,
  project: Project,
  agent: Agent,
  at: number,
) {
  for (let i = 0; i < L.EARNED_MIN_FINISHED; i++) {
    const task = seed.task(project, agent, { createdAt: at - 2 * DAY });
    seed.path(task, [
      ["working", at - DAY],
      ["review", at - DAY + HOUR],
      ["done", at - HOUR],
    ]);
    if (i < L.EARNED_MIN_PERMISSIONS) seed.permission(task, at - DAY + MINUTE, "allow");
  }
}

describe("the advisor service", () => {
  const db = freshDb();
  const bus = createBus();
  let clock = NOW;
  const advisor = createAdvisor({ db, bus, now: () => clock });
  afterAll(() => advisor.dispose());
  const seed = seeder(db);
  const project = seed.project();
  /** Seeding writes straight to the database; announce it the way the services would. */
  const seeded = (agent: Agent) => bus.emit("agent.updated", { agent });

  test("an empty project says why each figure is missing instead of showing zero", async () => {
    const quiet = seed.project({ checkCommand: null });
    const view = advisorViewSchema.parse(await advisor.view(quiet.id, 7));
    expect(view).toMatchObject({
      projectId: quiet.id,
      days: 7,
      computedAt: NOW,
      tips: [],
      enoughData: false,
      metrics: {
        waitedForYou: { value: null, reason: "No task was working in this period." },
        inReviewNow: { value: 0, reason: null },
        checksPassedFirstTime: { value: null, reason: "This project has no check command." },
        tokensPerFinishedTask: { value: null, reason: "No task was marked done in this period." },
        finishedTasks: 0,
      },
    });
    expect(await statusOf(() => advisor.view("nosuchproject", 7))).toBe(404);
  });

  test("one or two tasks never make a tip, however much they wait or sit in Review", async () => {
    const solo = seed.project();
    const agent = seed.agent({ name: "Solo" });
    const task = seed.task(solo, agent, { createdAt: NOW - 6 * DAY });
    const steps: Array<[Task["status"], number, NonNullable<Task["attention"]>["kind"]?]> = [];
    for (let i = 0; i < 5; i++) {
      const at = NOW - 5 * DAY + i * 3 * HOUR;
      steps.push(["working", at], ["needs_you", at + MINUTE, "permission"], ["working", at + HOUR]);
    }
    seed.path(task, [...steps, ["review", NOW - 4 * DAY]]);
    const duo = seed.project();
    for (let i = 0; i < 2; i++) {
      seed.path(seed.task(duo, agent, { createdAt: NOW - 5 * DAY }), [
        ["working", NOW - 4 * DAY],
        ["review", NOW - 3 * DAY],
      ]);
    }
    seeded(agent);
    expect((await advisor.view(solo.id, 7)).tips).toEqual([]);
    expect((await advisor.view(duo.id, 7)).tips).toEqual([]);
  });

  test("a turn time that cannot be measured is explained, never shown as negative", () => {
    const skewed = seed.agent({ name: "Skewed" });
    const task = seed.task(project, skewed, { createdAt: NOW - DAY });
    seed.turn(task, { startedAt: NOW - HOUR, endedAt: NOW - HOUR - 5 * MINUTE });
    seeded(skewed);
    expect(advisor.agentRecords().find((r) => r.agentId === skewed.id)?.medianTurnMs).toEqual({
      value: null,
      reason: "1 turn is left out: it ends before it starts.",
      sample: 0,
    });
  });

  test("applying earned_autonomy changes the agent and returns the undo", async () => {
    const mira = seed.agent({ name: "Mira" });
    seedCleanRecord(seed, project, mira, NOW);
    seeded(mira);
    const tipId = `earned_autonomy:agent:${mira.id}`;
    const view = await advisor.view(project.id, 7);
    expect(view.tips.map((t) => t.id)).toContain(tipId);
    expect(view.enoughData).toBe(true);
    const record = advisor.agentRecords().find((r) => r.agentId === mira.id);
    expect(record).toMatchObject({
      finishedTasks: L.EARNED_MIN_FINISHED,
      permissionsAsked: L.EARNED_MIN_PERMISSIONS,
      permissionsRefused: 0,
      earnedAutonomy: true,
      tip: { id: tipId },
    });

    const announced: Agent[] = [];
    const off = bus.on("agent.updated", ({ agent }) => announced.push(agent));
    const result = applyTipResultSchema.parse(advisor.apply(tipId));
    off();
    expect(result.agent.autonomy).toBe("free");
    expect(result.undo).toEqual({
      method: "PATCH",
      path: `/api/agents/${mira.id}`,
      body: { autonomy: "ask", expectedRevision: result.agent.revision },
    });
    expect(getAgent(db, mira.id)?.autonomy).toBe("free");
    expect(announced.map((a) => a.autonomy)).toEqual(["free"]);
    // The agent edit dropped the cached answer: the tip is gone at once.
    expect((await advisor.view(project.id, 7)).tips.map((t) => t.id)).not.toContain(tipId);
    // Applying it again finds the rule no longer holds.
    expect(await statusOf(() => advisor.apply(tipId))).toBe(409);
  });

  test("applying a tip whose record changed since it was shown is refused", async () => {
    const theo = seed.agent({ name: "Theo" });
    seedCleanRecord(seed, project, theo, NOW);
    seeded(theo);
    const tipId = `earned_autonomy:agent:${theo.id}`;
    expect((await advisor.view(project.id, 7)).tips.map((t) => t.id)).toContain(tipId);
    // A refusal lands after the tip was shown and cached.
    const task = seed.task(project, theo, { createdAt: NOW - DAY });
    seed.permission(task, NOW - MINUTE, "reject");
    expect(await statusOf(() => advisor.apply(tipId))).toBe(409);
    expect(getAgent(db, theo.id)?.autonomy).toBe("ask");
  });

  test("only earned_autonomy can be applied; bad ids are refused", async () => {
    expect(await statusOf(() => advisor.apply(`review_backlog:project:${project.id}`))).toBe(400);
    expect(await statusOf(() => advisor.apply("not a tip"))).toBe(400);
    expect(await statusOf(() => advisor.apply("earned_autonomy:agent:nosuchagent1"))).toBe(404);
    expect(await statusOf(() => advisor.dismiss("not a tip"))).toBe(400);
  });

  test("an id names the subject kind its rule issues, or it is no tip id", async () => {
    const kai = seed.agent({ name: "Kai" });
    seedCleanRecord(seed, project, kai, NOW);
    seeded(kai);
    for (const kind of ["task", "flow", "block", "project"]) {
      expect(await statusOf(() => advisor.apply(`earned_autonomy:${kind}:${kai.id}`))).toBe(400);
      expect(await statusOf(() => advisor.dismiss(`earned_autonomy:${kind}:${kai.id}`))).toBe(400);
    }
    expect(getAgent(db, kai.id)?.autonomy).toBe("ask");
    // file_overlap names two task ids, sorted; every other rule one id.
    const [low, high] = [newId(), newId()].sort();
    expect(await statusOf(() => advisor.dismiss(`file_overlap:task:${high}+${low}`))).toBe(400);
    expect(await statusOf(() => advisor.dismiss(`rework:agent:${low}+${high}`))).toBe(400);
  });

  test("only a tip that holds now can be dismissed, and the stored list is capped", async () => {
    const made = [`waiting_on_you:project:${project.id}`, `rework:agent:${newId()}`];
    for (const id of made) expect(await statusOf(() => advisor.dismiss(id))).toBe(404);
    expect(getSetting(db, DISMISSED_SETTING)).toBeUndefined();

    // A full list of older dismissals still in force, written before this one.
    const older = Object.fromEntries(
      Array.from({ length: L.ADVISOR_DISMISSED_MAX }, (_, i) => [
        `rework:agent:${newId()}`,
        NOW + DAY + i,
      ]),
    );
    db.query("INSERT INTO settings (key, value) VALUES (?1, ?2)").run(
      DISMISSED_SETTING,
      JSON.stringify(older),
    );
    const jo = seed.agent({ name: "Jo" });
    seedCleanRecord(seed, project, jo, NOW);
    seeded(jo);
    await advisor.dismiss(`earned_autonomy:agent:${jo.id}`);
    const stored = z.record(z.string(), z.number()).parse(getSetting(db, DISMISSED_SETTING));
    expect(Object.keys(stored)).toHaveLength(L.ADVISOR_DISMISSED_MAX);
    expect(stored[`earned_autonomy:agent:${jo.id}`]).toBe(NOW + L.ADVISOR_DISMISS_MS);
    db.query("DELETE FROM settings WHERE key = ?1").run(DISMISSED_SETTING);
  });

  test("a dismissed tip stays hidden for the dismissal period, then returns", async () => {
    const ines = seed.agent({ name: "Ines" });
    seedCleanRecord(seed, project, ines, NOW);
    seeded(ines);
    const tipId = `earned_autonomy:agent:${ines.id}`;
    const recordOf = () => advisor.agentRecords().find((r) => r.agentId === ines.id);
    expect((await advisor.view(project.id, 30)).tips.map((t) => t.id)).toContain(tipId);

    expect(dismissTipResultSchema.parse(await advisor.dismiss(tipId))).toEqual({
      id: tipId,
      until: NOW + L.ADVISOR_DISMISS_MS,
    });
    expect((await advisor.view(project.id, 30)).tips.map((t) => t.id)).not.toContain(tipId);
    // The record still says the rule holds; only the tip is hidden.
    expect(recordOf()).toMatchObject({ earnedAutonomy: true, tip: null });

    clock = NOW + L.ADVISOR_DISMISS_MS - MINUTE;
    expect(recordOf()?.tip).toBeNull();
    clock = NOW + L.ADVISOR_DISMISS_MS + MINUTE;
    expect((await advisor.view(project.id, 30)).tips.map((t) => t.id)).toContain(tipId);
    expect(recordOf()?.tip?.id).toBe(tipId);

    // A later dismissal drops the expired entry instead of keeping it forever.
    const una = seed.agent({ name: "Una" });
    seedCleanRecord(seed, project, una, clock);
    seeded(una);
    await advisor.dismiss(`earned_autonomy:agent:${una.id}`);
    expect(
      Object.keys(z.record(z.string(), z.number()).parse(getSetting(db, DISMISSED_SETTING))),
    ).toEqual([`earned_autonomy:agent:${una.id}`]);
    clock = NOW;
  });

  test("answers are cached until one of the project's tasks changes", async () => {
    const shop = seed.project();
    const agent = seed.agent();
    const view = () => advisor.view(shop.id, 7);
    const inReview = async () => (await view()).metrics.inReviewNow.value;
    expect(await inReview()).toBe(0);

    const first = seed.task(shop, agent, { status: "review", createdAt: NOW - HOUR });
    expect(await inReview()).toBe(0);
    bus.emit("task.updated", { task: first });
    expect(await inReview()).toBe(1);

    // An update that changes only the activity line keeps the cached answer.
    const second = seed.task(shop, agent, { status: "review", createdAt: NOW - HOUR });
    bus.emit("task.updated", { task: { ...first, activity: "Reading" } });
    expect(await inReview()).toBe(1);
    clock = NOW + L.ADVISOR_CACHE_MS;
    expect(await inReview()).toBe(2);
    clock = NOW;
    bus.emit("task.updated", { task: second });

    // Another project's archive leaves this one alone; this project's archive does not.
    const elsewhere: Task = { ...first, id: "otherprojtask", projectId: project.id };
    bus.emit("task.updated", { task: elsewhere });
    expect(await inReview()).toBe(2);
    seed.archive(first, NOW - MINUTE);
    bus.emit("task.updated", { task: { ...elsewhere, archivedAt: NOW - MINUTE } });
    expect(await inReview()).toBe(2);
    bus.emit("task.updated", { task: { ...first, archivedAt: NOW - MINUTE } });
    expect(await inReview()).toBe(1);

    // A check result arrives without a status change.
    expect((await view()).metrics.checksPassedFirstTime.value).toBeNull();
    seed.check(second, NOW - MINUTE, false);
    bus.emit("task.updated", {
      task: { ...second, checks: { status: "failed", summary: "1 failed", rounds: 0 } },
    });
    expect((await view()).metrics.checksPassedFirstTime).toMatchObject({ value: 0, sample: 1 });
  });

  test("an agent's record changing in one project drops its tip from every project", async () => {
    const a = seed.project();
    const b = seed.project();
    const ola = seed.agent({ name: "Ola" });
    seedCleanRecord(seed, a, ola, NOW);
    seed.path(seed.task(b, ola, { createdAt: NOW - DAY }), [
      ["working", NOW - 2 * HOUR],
      ["review", NOW - HOUR],
    ]);
    seeded(ola);
    const tipId = `earned_autonomy:agent:${ola.id}`;
    expect((await advisor.view(b.id, 7)).tips.map((t) => t.id)).toContain(tipId);
    // In project A the user refuses a permission while the task waits.
    const inA = seed.task(a, ola, { createdAt: NOW - HOUR });
    const waiting = seed.path(inA, [
      ["working", NOW - 30 * MINUTE],
      ["needs_you", NOW - 20 * MINUTE, "permission"],
    ]);
    bus.emit("task.updated", { task: waiting });
    seed.permission(inA, NOW - 20 * MINUTE, "reject");
    bus.emit("task.updated", { task: seed.status(waiting, "working", NOW - 10 * MINUTE) });
    expect(advisor.agentRecords().find((r) => r.agentId === ola.id)?.earnedAutonomy).toBe(false);
    expect((await advisor.view(b.id, 7)).tips.map((t) => t.id)).not.toContain(tipId);
  });
});

describe("the advisor routes", () => {
  let core: TestCore;
  const request = async (method: string, path: string, status: number, body?: unknown) => {
    const res = await core.api(path, {
      method,
      ...(body === undefined
        ? {}
        : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
    });
    const text = await res.text();
    if (res.status !== status) throw new Error(`${method} ${path}: ${res.status} ${text}`);
    return JSON.parse(text) as unknown;
  };

  afterAll(async () => {
    await core?.dispose();
  });

  test("view, records, apply, undo and dismiss over HTTP", async () => {
    core = await startTestCore();
    const now = Date.now();
    const seed = seeder(core.db);
    const project = seed.project({ createdAt: now - 60 * DAY });
    const agent = seed.agent({ name: "Ada", createdAt: now - 60 * DAY, updatedAt: now - 60 * DAY });
    seedCleanRecord(seed, project, agent, now);
    const tipId = `earned_autonomy:agent:${agent.id}`;
    const encoded = encodeURIComponent(tipId);

    const view = advisorViewSchema.parse(
      await request("GET", `/api/advisor?projectId=${project.id}&days=30`, 200),
    );
    expect(view.days).toBe(30);
    expect(view.metrics.finishedTasks).toBe(L.EARNED_MIN_FINISHED);
    expect(view.tips.map((t) => t.id)).toEqual([tipId]);
    // Seven days is the default period.
    expect(
      advisorViewSchema.parse(await request("GET", `/api/advisor?projectId=${project.id}`, 200))
        .days,
    ).toBe(7);
    await request("GET", `/api/advisor?projectId=${project.id}&days=5`, 400);
    await request("GET", "/api/advisor", 400);
    await request("GET", `/api/advisor?projectId=${newId()}`, 404);

    const records = z
      .array(agentRecordSchema)
      .parse(await request("GET", "/api/advisor/agents", 200));
    expect(records.find((r) => r.agentId === agent.id)).toMatchObject({
      earnedAutonomy: true,
      tip: { id: tipId },
    });

    const applied = applyTipResultSchema.parse(
      await request("POST", `/api/advisor/tips/${encoded}/apply`, 200),
    );
    expect(applied.agent.autonomy).toBe("free");
    await request("POST", `/api/advisor/tips/${encoded}/apply`, 409);
    // The undo is an ordinary request against the agents API.
    const undone = agentSchema.parse(
      await request(applied.undo.method, applied.undo.path, 200, applied.undo.body),
    );
    expect(undone.autonomy).toBe("ask");

    expect(
      dismissTipResultSchema.parse(
        await request("POST", `/api/advisor/tips/${encoded}/dismiss`, 200),
      ).id,
    ).toBe(tipId);
    const after = advisorViewSchema.parse(
      await request("GET", `/api/advisor?projectId=${project.id}&days=30`, 200),
    );
    expect(after.tips).toEqual([]);
    await request("POST", "/api/advisor/tips/nonsense/dismiss", 400);
    await request(
      "POST",
      `/api/advisor/tips/${encodeURIComponent(`waiting_on_you:project:${project.id}`)}/dismiss`,
      404,
    );
  });
});

describe("reading overlaps writes nothing into the repository", () => {
  let core: TestCore;
  afterAll(async () => {
    await core?.dispose();
  });

  test("the loose-object count is the same before and after GET /api/advisor", async () => {
    core = await startTestCore();
    const repo = await makeRepo({ "src/a.ts": "a\n" });
    dirs.push(repo);
    const sha = (await gitOk(repo, ["rev-parse", "HEAD"])).trim();
    const now = Date.now();
    const seed = seeder(core.db);
    const project = seed.project({ path: repo });
    const agent = seed.agent();
    for (const name of ["one", "two"]) {
      const parent = makeTempDir("vataha-wt-");
      dirs.push(parent);
      const path = join(parent, name);
      await gitOk(repo, ["worktree", "add", "-q", "-b", `vataha/${name}`, path, sha]);
      // Untracked content git would have to hash to stage it.
      writeFiles(path, { "src/a.ts": `${name}\n`, [`${name}.bin`]: `${crypto.randomUUID()}\n` });
      seed.task(project, agent, {
        isolation: "worktree",
        worktreePath: path,
        baseSha: sha,
        status: "working",
        createdAt: now - HOUR,
      });
    }
    const objects = async () =>
      (await gitOk(repo, ["count-objects", "-v"]))
        .split("\n")
        .filter((l) => /^(count|size):/.test(l));
    const before = await objects();
    const res = await core.api(`/api/advisor?projectId=${project.id}`);
    const view = advisorViewSchema.parse(await res.json());
    expect(view.tips.map((t) => t.rule)).toEqual(["file_overlap"]);
    expect(await objects()).toEqual(before);
  });
});

describe("the advisor over real history from the fake engine", () => {
  let core: TestCore;
  const project = makeTempDir("vataha-project-");
  dirs.push(project);
  afterAll(async () => {
    await core?.dispose();
  });

  const call = async (method: string, path: string, status: number, body?: unknown) => {
    const res = await core.api(path, {
      method,
      ...(body === undefined
        ? {}
        : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
    });
    const text = await res.text();
    if (res.status !== status) throw new Error(`${method} ${path}: ${res.status} ${text}`);
    return JSON.parse(text) as unknown;
  };
  const taskNow = async (id: string) => {
    const task = ((await call("GET", "/api/tasks", 200)) as Task[]).find((t) => t.id === id);
    if (!task) throw new Error(`task ${id} is not listed`);
    return task;
  };
  const until = async (id: string, status: Task["status"]) => {
    const deadline = Date.now() + 15_000;
    for (;;) {
      const task = await taskNow(id);
      if (task.status === status) return task;
      if (Date.now() > deadline) throw new Error(`task ${id} stayed ${task.status}, not ${status}`);
      await Bun.sleep(25);
    }
  };

  test("a permission wait and a check that fails once show up in the figures", async () => {
    core = await startTestCore();
    // Fails the first time it runs in the project folder, passes after.
    const flaky = bunLine(
      "const f=require('node:fs');const n=f.existsSync('runs')?Number(f.readFileSync('runs','utf8')):0;f.writeFileSync('runs',String(n+1));process.exit(n<1?1:0)",
    );
    const { id: projectId } = (await call("POST", "/api/projects", 201, {
      path: project,
      checkCommand: flaky,
    })) as Project;
    const agent = (await call("POST", "/api/agents", 201, {
      name: "Rhea",
      engineId: "fake",
      autonomy: "ask",
    })) as Agent;
    const task = (await call("POST", "/api/tasks", 201, {
      prompt: "usage: 300 120\npermission: Edit notes.md",
      projectId,
      agentId: agent.id,
      isolation: "none",
    })) as Task;
    const view = async () =>
      advisorViewSchema.parse(await call("GET", `/api/advisor?projectId=${projectId}`, 200));

    await call("POST", `/api/tasks/${task.id}/start`, 202);
    await until(task.id, "needs_you");
    await Bun.sleep(50);
    const { items } = (await call("GET", `/api/tasks/${task.id}/items?limit=200`, 200)) as {
      items: Array<{
        kind: string;
        requestId?: string;
        options?: Array<{ id: string; kind: string }>;
      }>;
    };
    const request = items.find((i) => i.kind === "permission");
    const allow = request?.options?.find((o) => o.kind.startsWith("allow"));
    if (!request?.requestId || !allow) throw new Error("no permission request to answer");
    await call("POST", `/api/permissions/${request.requestId}/answer`, 200, { optionId: allow.id });
    const reviewed = await until(task.id, "review");
    expect(reviewed.checks).toMatchObject({ status: "passed", rounds: 1 });

    const before = await view();
    expect(before.metrics.inReviewNow.value).toBe(1);
    expect(before.metrics.finishedTasks).toBe(0);
    expect(before.metrics.waitedForYou.value).toBeGreaterThanOrEqual(50);
    expect(before.metrics.waitedForYou.sample).toBe(1);
    expect(before.metrics.checksPassedFirstTime).toMatchObject({ value: 0, sample: 1 });

    // Marking it done is a status change: the cached answer is dropped at once.
    await call("POST", `/api/tasks/${task.id}/done`, 200, { expectedRevision: reviewed.revision });
    const after = await view();
    expect(after.metrics.inReviewNow.value).toBe(0);
    expect(after.metrics.finishedTasks).toBe(1);
    expect(after.metrics.tokensPerFinishedTask).toMatchObject({ value: 420, sample: 1 });
    // One task is far below every sample size: no tip.
    expect(after.tips).toEqual([]);

    const records = z.array(agentRecordSchema).parse(await call("GET", "/api/advisor/agents", 200));
    expect(records.find((r) => r.agentId === agent.id)).toMatchObject({
      finishedTasks: 1,
      permissionsAsked: 1,
      permissionsRefused: 0,
      checksPassedFirstTime: { value: 0, sample: 1 },
      earnedAutonomy: false,
      tip: null,
    });
    const record = records.find((r) => r.agentId === agent.id);
    expect(record?.medianTurnMs.value).toBeGreaterThan(0);
  });
});

test("a stale autonomy tip explains when project rules can no longer stop the engine", async () => {
  const db = freshDb();
  const seed = seeder(db);
  const project = seed.project();
  const agent = seed.agent();
  seedCleanRecord(seed, project, agent, NOW);
  const bus = createBus();
  let followsRules = true;
  const advisor = createAdvisor({
    db,
    bus,
    now: () => NOW,
    followsRules: () => followsRules,
    hasDenyRule: () => true,
    engineLabelOf: () => "Fake engine",
  });
  try {
    const tip = (await advisor.view(project.id, 7)).tips.find(
      (tip) => tip.rule === "earned_autonomy",
    );
    expect(tip).toBeDefined();
    if (!tip) throw new Error("Expected an eligible tip");
    followsRules = false;
    expect(() => advisor.apply(tip.id)).toThrow(
      "Fake engine does not ask before acting, so this project's rules cannot stop it.",
    );
    expect(await statusOf(() => advisor.apply(tip.id))).toBe(409);
    expect(getAgent(db, agent.id)?.autonomy).toBe("ask");
    bus.emit("project.updated", { project });
    expect(
      (await advisor.view(project.id, 7)).tips.some((tip) => tip.rule === "earned_autonomy"),
    ).toBe(false);
  } finally {
    advisor.dispose();
  }
});
