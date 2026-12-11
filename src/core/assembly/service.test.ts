import { afterEach, expect, test } from "bun:test";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Project } from "@shared/contracts";
import { newId } from "@shared/ids";
import { overlapMetric } from "../advisor/metrics";
import { createBus } from "../bus";
import { defaultSettings } from "../config/project-file";
import { openDatabase } from "../db/db";
import {
  agentToRow,
  assemblyRecordToRow,
  getTask,
  getTaskSession,
  insertRow,
  pageLandings,
  partRecordToRow,
  projectToRow,
} from "../db/rows";
import { createEngineRegistry, fakeEngine } from "../engines/registry";
import { createRoomService } from "../rooms/rooms";
import { createFakeSessions } from "../tasks/fake-sessions";
import { createTaskService } from "../tasks/tasks";
import { makeTempDir } from "../testing";
import { gitOk, headOf } from "../workspaces/git";
import { bunLine, commitAll, makeRepo, writeFiles } from "../workspaces/test-repo";
import { detachAt, landingCommit, treeOf } from "./git";
import { createAssemblyService } from "./service";
import { assemblyStore } from "./store";

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function harness(checkCommand: string | null = null, copyFiles: string[] = []) {
  const dataDir = makeTempDir();
  const repo = await makeRepo({ "api.ts": "export const routes = ['/health'];\n" });
  const db = openDatabase(dataDir);
  const bus = createBus();
  const sessions = createFakeSessions(db, bus);
  const engines = createEngineRegistry({ db, bus, builtins: [fakeEngine()] });
  const now = Date.now();
  const project = {
    id: newId(),
    name: "app",
    path: repo,
    setupCommand: null,
    checkCommand,
    createdAt: now,
  };
  const agent = {
    id: newId(),
    name: "Builder",
    engineId: "fake",
    model: null,
    engineMode: null,
    autonomy: "free" as const,
    instructions: "",
    color: "blue" as const,
    createdAt: now,
    updatedAt: now,
  };
  insertRow(db, "projects", projectToRow(project));
  insertRow(db, "agents", agentToRow(agent));
  const settingsFor = (p: Project) => ({ ...defaultSettings(p), copyFiles });
  const tasks = createTaskService({ db, bus, sessions, dataDir, settingsFor });
  const rooms = createRoomService({ db, bus, sessions, tasks });
  let service = createAssemblyService({ db, bus, tasks, rooms, dataDir, engines, settingsFor });
  tasks.attachAssembly(service);
  const room = rooms.create("Integration");
  const card = await tasks.create({
    projectId: project.id,
    prompt: "A feature",
    kind: "assembly",
    baseRef: "main",
    roomId: room.id,
  });
  await tasks.ensureWorkspace(card.id);
  const saved = getTask(db, card.id);
  if (!saved?.worktreePath || !saved.baseSha) throw new Error("Missing assembly workspace");
  const initialTip = saved.baseSha;
  await detachAt(saved.worktreePath, saved.baseSha);
  insertRow(
    db,
    "assemblies",
    assemblyRecordToRow({
      taskId: card.id,
      verifiedTip: saved.baseSha,
      contract: "Keep both routes",
      contractUpdatedAt: now,
      paused: false,
      checksMode: "combined",
      tipCheck: { status: "passed", sha: saved.baseSha, summary: null, at: now },
      removedParts: {},
      updatedAt: now,
    }),
  );
  async function newPart(title: string, dependsOn: string[] = []) {
    const task = await tasks.create({
      projectId: project.id,
      agentId: agent.id,
      title,
      prompt: title,
      parentTaskId: card.id,
      ownWorktreeFrom: initialTip,
    });
    insertRow(
      db,
      "assembly_parts",
      partRecordToRow({
        taskId: task.id,
        dependsOn,
        landedSha: null,
        lastSyncedTip: initialTip,
        checkOutputs: [],
        excluded: false,
        attempts: 0,
        pendingCommits: 0,
        commitAsked: false,
        merging: null,
        approvedMerges: [],
        nextPromptLines: [],
        contractSeenAt: null,
      }),
    );
    rooms.addMember(room.id, task.id);
    return task;
  }
  async function part(title: string) {
    const task = await newPart(title);
    await tasks.start(task.id);
    const started = getTask(db, task.id);
    const session = getTaskSession(db, task.id);
    if (!started?.worktreePath || !session) throw new Error("Part did not start");
    sessions.finish(session.id, "cancelled");
    return { ...started, worktreePath: started.worktreePath, sessionId: session.id };
  }
  cleanups.push(async () => {
    await service.dispose();
    rooms.dispose();
    await tasks.dispose();
    await sessions.stopAll();
    db.close();
    rmSync(dataDir, { recursive: true, force: true });
    rmSync(repo, { recursive: true, force: true });
  });
  return {
    db,
    bus,
    tasks,
    sessions,
    get service() {
      return service;
    },
    async restart() {
      await service.dispose();
      service = createAssemblyService({ db, bus, tasks, rooms, dataDir, engines, settingsFor });
      tasks.attachAssembly(service);
      await service.recover();
      await service.idle();
    },
    dataDir,
    project,
    rooms,
    repo,
    card: saved,
    part,
    newPart,
    log: () => pageLandings(db, card.id, { limit: 100 }).landings,
    async land(id: string) {
      await service.land(card.id, id);
      await service.idle();
    },
  };
}

test("a failed combined check leaves the branch and the part intact, and re-landing keeps its work (t1b)", async () => {
  const h = await harness(bunLine("if (!require('fs').existsSync('.gitignore')) process.exit(1)"));
  const p = await h.part("API");
  writeFiles(p.worktreePath, { "new.ts": "export const added = true;\n" });
  const original = await commitAll(p.worktreePath, "Add API");
  await h.land(p.id);
  expect(h.log()[0]?.status).toBe("checks_failed");
  expect(await headOf(h.repo)).toBe(h.card.baseSha);
  expect(await headOf(p.worktreePath)).toBe(original);
  h.sessions.finish(p.sessionId, "cancelled");
  writeFiles(p.worktreePath, { ".gitignore": "coverage/\n" });
  await commitAll(p.worktreePath, "Fix checks");
  await h.land(p.id);
  expect(h.log()[0]?.status).toBe("landed");
  expect(await gitOk(h.repo, ["show", `${h.card.branch}:new.ts`])).toContain("added");
  expect(await gitOk(h.card.worktreePath ?? "", ["rev-parse", "HEAD"])).toBe(
    await gitOk(h.repo, ["rev-parse", h.card.branch ?? ""]),
  );
});

function controlledCheck(h: Awaited<ReturnType<typeof harness>>, flag = "pass") {
  const script = join(h.dataDir, "check.cjs");
  const flagPath = join(h.dataDir, "check-flag");
  const countPath = join(h.dataDir, "check-count");
  writeFileSync(flagPath, flag);
  writeFileSync(countPath, "0");
  writeFileSync(
    script,
    `const fs = require('node:fs'); const path = require('node:path');
const flag = path.join(__dirname, 'check-flag'); const count = path.join(__dirname, 'check-count');
const n = Number(fs.readFileSync(count, 'utf8')) + 1; fs.writeFileSync(count, String(n));
while (fs.readFileSync(flag, 'utf8') === 'wait') Bun.sleepSync(10);
const mode = fs.readFileSync(flag, 'utf8'); console.log('Controlled check ' + n);
if (mode === 'fail' || (mode === 'flaky' && n === 1)) process.exit(1);
`,
  );
  h.db
    .query("UPDATE projects SET check_command=?1 WHERE id=?2")
    .run(`"${process.execPath}" "${script}"`, h.project.id);
  return {
    set: (value: string) => writeFileSync(flagPath, value),
    runs: () => Number(readFileSync(countPath, "utf8")),
  };
}

async function until(check: () => boolean) {
  const deadline = Date.now() + 5000;
  while (!check()) {
    if (Date.now() > deadline) throw new Error("Timed out waiting for integration");
    await Bun.sleep(10);
  }
}

test("pause holds landings and lazy sync; excluding a landed part keeps its code", async () => {
  const h = await harness();
  const p = await h.part("API");
  writeFiles(p.worktreePath, { "new.ts": "new\n" });
  await commitAll(p.worktreePath, "New work");
  await h.service.update(h.card.id, { paused: true });
  await h.land(p.id);
  expect(h.log()[0]?.status).toBe("queued");
  await h.service.update(h.card.id, { paused: false });
  await h.service.idle();
  expect(h.log()[0]?.status).toBe("landed");
  await h.service.exclude(h.card.id, p.id);
  writeFiles(p.worktreePath, { "new.ts": "not landed\n" });
  await commitAll(p.worktreePath, "More work");
  await h.land(p.id);
  expect(await gitOk(h.repo, ["show", `${h.card.branch}:new.ts`])).toBe("new\n");
  expect(h.service.get(h.card.id).parts[0]?.state).toBe("excluded");
});

test("a dependent starts from the verified tip; removed dependencies block until explicitly removed", async () => {
  const h = await harness();
  const a = await h.part("API");
  const b = await h.newPart("UI", [a.id]);
  expect(() => h.tasks.begin(b.id)).toThrow("Waiting");
  writeFiles(a.worktreePath, { "new.ts": "new\n" });
  await commitAll(a.worktreePath, "API");
  await h.land(a.id);
  const tip = h.service.get(h.card.id).verifiedTip;
  expect(getTask(h.db, b.id)?.baseSha).toBe(tip);
  expect(await headOf(getTask(h.db, b.id)?.worktreePath ?? "")).toBe(tip);
  const c = await h.newPart("Docs", [a.id]);
  await h.service.exclude(h.card.id, a.id);
  expect(() => h.tasks.begin(c.id)).toThrow("Blocked");
  await h.service.updatePart(h.card.id, c.id, { dependsOn: [] });
  await h.tasks.start(c.id);
  expect(getTask(h.db, c.id)?.status).toBe("working");
});

test("Done reads current git state, and local finish refuses each unsafe checkout", async () => {
  const h = await harness();
  const p = await h.part("API");
  writeFiles(p.worktreePath, { "new.ts": "new\n" });
  await commitAll(p.worktreePath, "New work");
  await expect(Promise.resolve().then(() => h.tasks.markDone(p.id))).rejects.toThrow("Land now");
  await h.land(p.id);
  writeFiles(h.repo, { dirty: "dirty\n" });
  expect((await h.service.finishPreview(h.card.id)).merge.blocked).toContain("uncommitted");
  rmSync(join(h.repo, "dirty"));
  await gitOk(h.repo, ["switch", "-c", "different"]);
  await expect(h.service.finish(h.card.id, { way: "merge" })).rejects.toThrow("base branch");
  await gitOk(h.repo, ["switch", "main"]);
  const other = await h.tasks.create({
    projectId: h.project.id,
    prompt: "Shared checkout",
    isolation: "none",
  });
  await h.tasks.start(other.id);
  expect((await h.service.finishPreview(h.card.id)).merge.blocked).toContain("without isolation");
  await h.tasks.stop(other.id);
  await h.service.finish(h.card.id, { way: "merge" });
  expect(await headOf(h.repo)).toBe(h.service.get(h.card.id).verifiedTip);
});

test("a failed base update keeps the coworker's commit, then a passing retry can finish (t2)", async () => {
  const h = await harness();
  const p = await h.part("API");
  writeFiles(p.worktreePath, { "feature.ts": "feature\n" });
  await commitAll(p.worktreePath, "Feature");
  await h.land(p.id);
  const tip = h.service.get(h.card.id).verifiedTip;
  writeFiles(h.repo, { "coworker.ts": "coworker\n" });
  const coworker = await commitAll(h.repo, "Coworker");
  expect((await h.service.finishPreview(h.card.id)).merge.blocked).toContain("Update from base");
  const control = controlledCheck(h, "fail");
  await h.service.updateBase(h.card.id);
  await h.service.idle();
  expect(h.log()[0]?.status).toBe("checks_failed");
  expect(h.service.get(h.card.id).verifiedTip).toBe(tip);
  expect(await headOf(h.repo)).toBe(coworker);
  control.set("pass");
  await h.service.updateBase(h.card.id);
  await h.service.idle();
  await h.service.finish(h.card.id, { way: "merge" });
  expect(readFileSync(join(h.repo, "coworker.ts"), "utf8")).toBe("coworker\n");
});

test("delete during a landing waits and its safeguard counts every family branch (t11)", async () => {
  const h = await harness();
  const p = await h.part("API");
  writeFiles(p.worktreePath, { "new.ts": "new\n" });
  await commitAll(p.worktreePath, "New work");
  const control = controlledCheck(h, "wait");
  await h.service.land(h.card.id, p.id);
  await until(() => control.runs() > 0);
  let deleted = false;
  const deletion = h.tasks.remove(p.id).then(() => {
    deleted = true;
  });
  // The pending rejection is consumed below, after releasing the check.
  const outcome = deletion.then(
    () => null,
    (error: unknown) => error,
  );
  await Bun.sleep(25);
  expect(deleted).toBe(false);
  control.set("pass");
  expect(await outcome).toBeNull();
  await expect(h.tasks.remove(h.card.id)).rejects.toMatchObject({ status: 409 });
  expect(await gitOk(h.repo, ["show", `${h.card.branch}:new.ts`])).toBe("new\n");
});

test("a flaky combined check reruns exactly once and a CAS refusal never overwrites the external tip", async () => {
  const h = await harness();
  const p = await h.part("API");
  writeFiles(p.worktreePath, { "new.ts": "new\n" });
  await commitAll(p.worktreePath, "New work");
  const control = controlledCheck(h, "flaky");
  await h.land(p.id);
  expect(control.runs()).toBe(2);
  expect(h.log()[0]?.status).toBe("landed");
  writeFiles(p.worktreePath, { "more.ts": "more\n" });
  await commitAll(p.worktreePath, "More work");
  control.set("wait");
  await h.service.land(h.card.id, p.id);
  await until(() => control.runs() === 3);
  const external = await gitOk(h.repo, [
    "commit-tree",
    "HEAD^{tree}",
    "-p",
    "HEAD",
    "-m",
    "Outside",
  ]);
  await gitOk(h.repo, ["update-ref", `refs/heads/${h.card.branch}`, external.trim()]);
  control.set("pass");
  await h.service.idle();
  expect(h.log()[0]?.detail).toContain("moved outside");
  expect((await gitOk(h.repo, ["rev-parse", h.card.branch ?? ""])).trim()).toBe(external.trim());
});

for (const stage of [
  "queued",
  "sync",
  "checked",
  "candidate",
  "cas",
  "recorded",
  "detached",
  "notified",
] as const) {
  test(`crash recovery after ${stage} preserves the verified branch and finishes notification and dependents`, async () => {
    const h = await harness();
    const p = await h.part("API");
    const dependent = await h.newPart("UI", [p.id]);
    writeFiles(p.worktreePath, { "new.ts": "new\n" });
    const head = await commitAll(p.worktreePath, "New work");
    const store = assemblyStore(h.db);
    const tip = h.service.get(h.card.id).verifiedTip;
    const landing = store.enqueue(h.card.id, p);
    if (stage !== "queued")
      store.saveLanding(landing.id, { status: "running", tipBefore: tip, startedAt: Date.now() });
    if (stage === "sync") store.savePart(p.id, { merging: tip });
    const candidate = await landingCommit(
      h.repo,
      await treeOf(h.repo, head),
      [tip, head],
      "Land API",
      join(h.dataDir, "no-hooks"),
    );
    if (["candidate", "cas", "recorded", "detached", "notified"].includes(stage)) {
      store.saveLanding(landing.id, { partHead: head, tipAfter: candidate, files: ["new.ts"] });
      store.saveProgress(landing.id, { checkStatus: "none", finalizedAt: null, baseSha: null });
    }
    if (["cas", "recorded", "detached", "notified"].includes(stage))
      await gitOk(h.repo, ["update-ref", `refs/heads/${h.card.branch}`, candidate, tip]);
    if (["recorded", "detached", "notified"].includes(stage)) {
      store.saveAssembly(h.card.id, {
        verifiedTip: candidate,
        tipCheck: { status: "none", sha: candidate, summary: null, at: Date.now() },
      });
      store.savePart(p.id, { landedSha: head, pendingCommits: 0 });
      store.saveLanding(landing.id, { status: "landed", endedAt: Date.now() });
    }
    if (["detached", "notified"].includes(stage))
      await detachAt(h.card.worktreePath ?? "", candidate);
    if (stage === "notified") {
      h.rooms.post(h.card.roomId ?? "", {
        sender: "system",
        text: "API landed: `new.ts`.",
        mentions: [],
        depth: 0,
      });
      store.saveProgress(landing.id, { ...store.progress(landing.id), finalizedAt: Date.now() });
    }
    await h.restart();
    expect(h.service.get(h.card.id).parts[0]?.landedSha).toBe(head);
    expect(getTask(h.db, dependent.id)?.status).toBe("working");
    const notifications = h.rooms
      .messages(h.card.roomId ?? "", { limit: 100 })
      .messages.filter((m) => m.text.includes("API landed"));
    expect(notifications).toHaveLength(1);
    expect(notifications[0]?.mentions).toEqual([]);
    const verified = h.service.get(h.card.id).verifiedTip;
    expect(await headOf(h.card.worktreePath ?? "")).toBe(verified);
    expect((await gitOk(h.repo, ["rev-parse", h.card.branch ?? ""])).trim()).toBe(verified);
  });
}

test("recovery refuses an unrelated commit even when its first parent is the saved tip", async () => {
  const h = await harness();
  const original = h.service.get(h.card.id).verifiedTip;
  const external = (
    await gitOk(h.repo, ["commit-tree", "HEAD^{tree}", "-p", original, "-m", "Unverified"])
  ).trim();
  await gitOk(h.repo, ["update-ref", `refs/heads/${h.card.branch}`, external, original]);
  await h.restart();
  expect(h.service.get(h.card.id).verifiedTip).toBe(original);
  expect(getTask(h.db, h.card.id)?.attention?.detail).toContain("moved outside");
});

test("Stop never queues a landing, and drift and leftover markers are refused without an attempt (t12)", async () => {
  const h = await harness();
  const p = await h.part("API");
  writeFiles(p.worktreePath, { "new.ts": "new\n" });
  await commitAll(p.worktreePath, "New work");
  await h.service.idle();
  expect(h.log()).toEqual([]);
  await gitOk(p.worktreePath, ["switch", "-c", "feature-drift"]);
  await h.land(p.id);
  expect(h.log()[0]).toMatchObject({ status: "refused", counted: false });
  expect(h.log()[0]?.detail).toContain("feature-drift");
  await gitOk(p.worktreePath, ["switch", p.branch ?? ""]);
  writeFiles(p.worktreePath, { "new.ts": "<<<<<<< HEAD\nours\n=======\ntheirs\n>>>>>>> other\n" });
  await commitAll(p.worktreePath, "Broken resolution");
  await h.land(p.id);
  expect(h.log()[0]).toMatchObject({ status: "refused", counted: false });
  expect(h.log()[0]?.detail).toContain("conflict marker");
});

test("a merge that drops the integration side is held and names its owner (t3)", async () => {
  const h = await harness();
  const a = await h.part("Users");
  const b = await h.part("Orders");
  writeFiles(a.worktreePath, { "api.ts": "export const routes = ['/health', '/users'];\n" });
  await commitAll(a.worktreePath, "Users route");
  writeFiles(b.worktreePath, { "api.ts": "export const routes = ['/health', '/orders'];\n" });
  await commitAll(b.worktreePath, "Orders route");
  await h.land(a.id);
  await h.land(b.id);
  expect(h.log()[0]?.status).toBe("conflict");
  h.sessions.finish(b.sessionId, "cancelled");
  await gitOk(b.worktreePath, ["merge", "-s", "ours", "--no-edit", h.card.branch ?? ""]);
  await h.land(b.id);
  expect(h.log()[0]?.status).toBe("held_resolution");
  expect(h.log()[0]?.droppedLines[0]?.landedBy?.title).toBe("Users");
  expect(getTask(h.db, b.id)?.attention?.kind).toBe("landing");
});

test("untracked check outputs never block or enter the landed tree", async () => {
  const h = await harness(
    bunLine(
      "require('fs').mkdirSync('coverage', {recursive:true}); require('fs').writeFileSync('coverage/report', 'ok')",
    ),
  );
  const p = await h.part("API");
  writeFiles(p.worktreePath, { "new.ts": "new\n" });
  await commitAll(p.worktreePath, "New work");
  await h.land(p.id);
  expect(h.log()[0]?.status).toBe("landed");
  expect(await gitOk(h.repo, ["ls-tree", "-r", "--name-only", h.card.branch ?? ""])).not.toContain(
    "coverage",
  );
  expect(h.service.get(h.card.id).parts[0]?.checkOutputs).toEqual(["coverage/"]);
  await h.land(p.id);
  expect(h.log()).toHaveLength(1);
});

test("rewriting a landed commit needs the user even if no new content commit is ahead (t7)", async () => {
  const h = await harness();
  const p = await h.part("API");
  writeFiles(p.worktreePath, { "new.ts": "old\n" });
  await commitAll(p.worktreePath, "New work");
  await h.land(p.id);
  writeFiles(p.worktreePath, { "new.ts": "amended\n" });
  await gitOk(p.worktreePath, ["add", "new.ts"]);
  await gitOk(p.worktreePath, ["commit", "--amend", "--no-edit"]);
  await h.land(p.id);
  expect(getTask(h.db, p.id)?.attention).toMatchObject({ kind: "landing" });
  expect(h.log()[0]?.detail).toContain("rewritten");
});

test("the Advisor pairs assembly parts and the Changes view uses their current merge base (t6)", async () => {
  const h = await harness();
  const a = await h.part("Users");
  const b = await h.part("Orders");
  writeFiles(a.worktreePath, { "api.ts": "users\n", "users.ts": "user\n" });
  await commitAll(a.worktreePath, "Users");
  writeFiles(b.worktreePath, { "api.ts": "orders\n" });
  await commitAll(b.worktreePath, "Orders");
  const pairs = await overlapMetric(h.db, h.card.projectId);
  expect(pairs.pairs[0]?.files).toContain("api.ts");
  expect(new Set([pairs.pairs[0]?.a.taskId, pairs.pairs[0]?.b.taskId])).toEqual(
    new Set([a.id, b.id]),
  );
  await h.land(a.id);
  await gitOk(b.worktreePath, ["merge", "-s", "ours", "--no-edit", h.card.branch ?? ""]);
  const changes = await h.tasks.changes(b.id);
  expect(changes.baseSha).toBe(h.service.get(h.card.id).verifiedTip);
  expect(changes.files.find((f) => f.path === "users.ts")?.status).toBe("deleted");
});

test("a held git lock is transient and never spends an attempt", async () => {
  const h = await harness();
  const p = await h.part("API");
  writeFiles(p.worktreePath, { "new.ts": "new\n" });
  await commitAll(p.worktreePath, "New work");
  const lock = (await gitOk(p.worktreePath, ["rev-parse", "--git-path", "index.lock"])).trim();
  await Bun.write(lock, "locked");
  const release = setTimeout(() => rmSync(lock, { force: true }), 30);
  try {
    await h.land(p.id);
    expect(h.log()[0]?.status).toBe("landed");
    expect(h.service.get(h.card.id).parts[0]?.attempts).toBe(0);
  } finally {
    clearTimeout(release);
    rmSync(lock, { force: true });
  }
});

test("copied files do not block a landing and cannot enter its committed tree", async () => {
  const h = await harness(null, ["local.env"]);
  writeFiles(h.repo, { "local.env": "test fixture only\n" });
  const p = await h.part("API");
  writeFiles(p.worktreePath, { "safe.ts": "safe\n" });
  await gitOk(p.worktreePath, ["add", "safe.ts"]);
  await gitOk(p.worktreePath, ["commit", "-m", "Safe work"]);
  await h.land(p.id);
  expect(h.log()[0]?.status).toBe("landed");
  const tip = h.service.get(h.card.id).verifiedTip;
  expect(await gitOk(h.repo, ["ls-tree", "-r", "--name-only", tip])).not.toContain("local.env");
  await gitOk(p.worktreePath, ["add", "local.env"]);
  await gitOk(p.worktreePath, ["commit", "-m", "Accidentally include copied data"]);
  await h.land(p.id);
  expect(h.log()[0]?.status).toBe("refused");
  expect(h.log()[0]?.detail).toContain("copied files");
  expect(h.service.get(h.card.id).verifiedTip).toBe(tip);
});

test("remembered check outputs cannot be committed into a later landing", async () => {
  const h = await harness(
    bunLine(
      "require('fs').mkdirSync('coverage', {recursive:true}); require('fs').writeFileSync('coverage/report', 'ok')",
    ),
  );
  const p = await h.part("API");
  writeFiles(p.worktreePath, { "new.ts": "new\n" });
  await commitAll(p.worktreePath, "New work");
  await h.land(p.id);
  const tip = h.service.get(h.card.id).verifiedTip;
  await commitAll(p.worktreePath, "Accidentally include coverage");
  await h.land(p.id);
  expect(h.log()[0]?.status).toBe("refused");
  expect(h.log()[0]?.detail).toContain("check outputs");
  expect(h.service.get(h.card.id).verifiedTip).toBe(tip);
});

test("a queued part that starts a turn is skipped and requeued only after a completed turn", async () => {
  const h = await harness();
  const p = await h.part("API");
  writeFiles(p.worktreePath, { "new.ts": "new\n" });
  const head = await commitAll(p.worktreePath, "New work");
  await h.service.update(h.card.id, { paused: true });
  await h.service.land(h.card.id, p.id);
  await h.tasks.send(p.id, "Keep working");
  await h.service.update(h.card.id, { paused: false });
  await h.service.idle();
  expect(h.log()[0]).toMatchObject({ status: "skipped", counted: false });
  expect(h.service.get(h.card.id).parts[0]?.landedSha).toBeNull();
  h.sessions.finish(p.sessionId, "completed");
  await until(() => h.log()[0]?.status === "landed");
  expect(h.service.get(h.card.id).parts[0]?.landedSha).toBe(head);
});

test("a submodule bump is checked out in the integration folder and before the next turn (t4)", async () => {
  const h = await harness();
  const library = await makeRepo({ "version.txt": "one\n" });
  cleanups.push(async () => rmSync(library, { recursive: true, force: true }));
  const one = await headOf(library);
  if (!one) throw new Error("The library has no commit");
  writeFiles(library, { "version.txt": "two\n" });
  const two = await commitAll(library, "Library two");
  const a = await h.part("Library");
  const prime = async (folder: string) =>
    gitOk(library, ["worktree", "add", "--detach", join(folder, "lib"), one]);
  await prime(a.worktreePath);
  await prime(h.card.worktreePath ?? "");
  writeFiles(a.worktreePath, {
    ".gitmodules": `[submodule "lib"]\n\tpath = lib\n\turl = ${JSON.stringify(library.replaceAll("\\", "/"))}\n`,
  });
  await commitAll(a.worktreePath, "Add library");
  await h.land(a.id);
  expect(h.log()[0]?.status).toBe("landed");
  const b = await h.part("Bump");
  const c = await h.part("Consumer");
  await prime(b.worktreePath);
  await prime(c.worktreePath);
  await gitOk(join(b.worktreePath, "lib"), ["checkout", "--detach", two]);
  await commitAll(b.worktreePath, "Bump library");
  h.db
    .query("UPDATE projects SET check_command=?2 WHERE id=?1")
    .run(
      h.project.id,
      bunLine(
        "process.exit(require('fs').readFileSync('lib/version.txt', 'utf8').trim() === 'two' ? 0 : 1)",
      ),
    );
  await h.land(b.id);
  expect(h.log()[0]?.status).toBe("landed");
  expect(await headOf(join(h.card.worktreePath ?? "", "lib"))).toBe(two);
  const session = getTaskSession(h.db, c.id);
  if (!session) throw new Error("Missing consumer session");
  expect(await h.service.beforeTurn(session, false)).toContain(
    "Their work is in your workspace now",
  );
  expect(readFileSync(join(c.worktreePath, "lib", "version.txt"), "utf8").trim()).toBe("two");
  expect(await gitOk(library, ["remote"])).toBe("");
});

test("shutdown before a check starts is bounded and leaves the landing queued for restart", async () => {
  const h = await harness();
  const p = await h.part("API");
  const control = controlledCheck(h, "wait");
  writeFiles(p.worktreePath, { "new.ts": "new\n" });
  const head = await commitAll(p.worktreePath, "New work");
  await h.service.land(h.card.id, p.id);
  const stopped = h.service.dispose();
  const bounded = await Promise.race([
    stopped.then(() => true),
    Bun.sleep(2_000).then(() => false),
  ]);
  control.set("pass");
  await stopped;
  expect(bounded).toBe(true);
  expect(h.log()[0]?.status).toBe("queued");
  expect(h.log()[1]?.status).toBe("interrupted");
  await h.restart();
  expect(h.service.get(h.card.id).parts[0]?.landedSha).toBe(head);
});
