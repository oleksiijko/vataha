import { afterEach, expect, test } from "bun:test";
import { rmSync } from "node:fs";
import { newId } from "@shared/ids";
import { overlapMetric } from "../advisor/metrics";
import { createBus } from "../bus";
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
import { createRoomService } from "../rooms/rooms";
import { createFakeSessions } from "../tasks/fake-sessions";
import { createTaskService } from "../tasks/tasks";
import { makeTempDir } from "../testing";
import { gitOk, headOf } from "../workspaces/git";
import { bunLine, commitAll, makeRepo, writeFiles } from "../workspaces/test-repo";
import { detachAt } from "./git";
import { createAssemblyService } from "./service";

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function harness(checkCommand: string | null = null) {
  const dataDir = makeTempDir();
  const repo = await makeRepo({ "api.ts": "export const routes = ['/health'];\n" });
  const db = openDatabase(dataDir);
  const bus = createBus();
  const sessions = createFakeSessions(db, bus);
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
  const tasks = createTaskService({ db, bus, sessions, dataDir });
  const rooms = createRoomService({ db, bus, sessions, tasks });
  const service = createAssemblyService({ db, bus, tasks, rooms, dataDir });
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
  async function part(title: string) {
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
        dependsOn: [],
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
    service,
    repo,
    card: saved,
    part,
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
