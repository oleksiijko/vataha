import type { SQLQueryBindings } from "bun:sqlite";
import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import type { Project, Task } from "@shared/contracts";
import { newId } from "@shared/ids";
import { type Db, openDatabase } from "../db/db";
import { ignoresCase } from "../platform/paths";
import { isProcessRunning } from "../platform/process";
import { makeTempDir } from "../testing";
import { gitOk } from "../workspaces/git";
import { makeRepo, writeFiles } from "../workspaces/test-repo";
import {
  agentRecordMetrics,
  checksMetric,
  finishedMetric,
  median,
  overlapMetric,
  periodOf,
  projectMetrics,
  reviewMetric,
  waitingMetric,
} from "./metrics";
import { DAY, HOUR, MINUTE, NOW, seeder, usage } from "./test-kit";

const dirs: string[] = [];
const dbs: Db[] = [];
afterAll(() => {
  for (const db of dbs) db.close();
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

/** A database of its own, so one test's history never leaks into another's. */
function freshDb(): Db {
  const dir = makeTempDir();
  dirs.push(dir);
  const db = openDatabase(dir);
  dbs.push(db);
  return db;
}

const week = { since: NOW - 7 * DAY, now: NOW };

test("median takes the middle value, or the mean of the two middle ones", () => {
  expect(median([])).toBeNull();
  expect(median([5])).toBe(5);
  expect(median([9, 1, 5])).toBe(5);
  expect(median([4, 1, 3, 2])).toBe(2.5);
});

describe("waiting for the user", () => {
  const db = freshDb();
  const seed = seeder(db);
  const project = seed.project();
  const other = seed.project();
  const a1 = seed.agent({ name: "Mira" });
  const a2 = seed.agent({ name: "Theo" });

  // 2 h for a permission, inside the period.
  seed.path(seed.task(project, a1, { createdAt: NOW - 10 * DAY }), [
    ["working", NOW - 3 * DAY],
    ["needs_you", NOW - 3 * DAY + HOUR, "permission"],
    ["working", NOW - 3 * DAY + 3 * HOUR],
    ["review", NOW - 2 * DAY],
  ]);
  // A question that started before the period: only the hour inside it counts.
  seed.path(seed.task(project, a2, { createdAt: NOW - 10 * DAY }), [
    ["working", NOW - 8 * DAY],
    ["needs_you", NOW - 7 * DAY - HOUR, "question"],
    ["working", NOW - 7 * DAY + HOUR],
    ["review", NOW - 7 * DAY + 2 * HOUR],
  ]);
  // Still waiting after a failed turn: counts up to now.
  seed.path(seed.task(project, a1, { createdAt: NOW - DAY }), [
    ["working", NOW - 2 * HOUR],
    ["needs_you", NOW - HOUR, "failed"],
  ]);
  // Archived while waiting: counts up to the archiving.
  const archived = seed.path(seed.task(project, a2, { createdAt: NOW - 6 * DAY }), [
    ["working", NOW - 5 * DAY - HOUR],
    ["needs_you", NOW - 5 * DAY, "permission"],
  ]);
  seed.archive(archived, NOW - 5 * DAY + 30 * MINUTE);
  // Another project's waiting is not this project's.
  seed.path(seed.task(other, a1), [
    ["working", NOW - 2 * DAY],
    ["needs_you", NOW - 2 * DAY + HOUR, "permission"],
  ]);
  // Waited a day, all of it three weeks ago.
  seed.path(seed.task(project, a1, { createdAt: NOW - 25 * DAY }), [
    ["working", NOW - 20 * DAY],
    ["needs_you", NOW - 19 * DAY, "gate"],
    ["working", NOW - 18 * DAY],
    ["review", NOW - 17 * DAY],
  ]);

  test("sums needs_you time clipped to the period, by reason and by agent", () => {
    const waiting = waitingMetric(db, { project: project.id, ...week });
    expect(waiting.totalMs).toBe(4.5 * HOUR);
    expect(waiting.waits).toBe(4);
    expect(waiting.tasks).toBe(4);
    expect(waiting.activeTasks).toBe(4);
    expect(waiting.byReason[0]).toEqual({ kind: "permission", ms: 2.5 * HOUR, waits: 2 });
    expect(waiting.byReason.find((r) => r.kind === "question")?.ms).toBe(HOUR);
    expect(waiting.byReason.find((r) => r.kind === "failed")?.ms).toBe(HOUR);
    expect(waiting.byAgent).toEqual([
      { agentId: a1.id, ms: 3 * HOUR, waits: 2 },
      { agentId: a2.id, ms: 1.5 * HOUR, waits: 2 },
    ]);
  });

  test("a longer period reaches older waits", () => {
    const month = waitingMetric(db, { project: project.id, since: NOW - 30 * DAY, now: NOW });
    expect(month.totalMs).toBe(2 * HOUR + 2 * HOUR + HOUR + 30 * MINUTE + DAY);
    expect(month.byReason.find((r) => r.kind === "gate")?.ms).toBe(DAY);
  });

  test("a project where nothing ran has no active tasks", () => {
    const quiet = seed.project();
    expect(waitingMetric(db, { project: quiet.id, ...week })).toMatchObject({
      totalMs: 0,
      waits: 0,
      activeTasks: 0,
    });
  });
});

describe("tasks in review now", () => {
  const db = freshDb();
  const seed = seeder(db);
  const project = seed.project();
  const agent = seed.agent();
  const toReview = (at: number) =>
    seed.path(seed.task(project, agent, { createdAt: NOW - 5 * DAY }), [
      ["working", NOW - 5 * DAY],
      ["review", at],
    ]);
  toReview(NOW - HOUR);
  toReview(NOW - 3 * HOUR);
  const oldest = toReview(NOW - 2 * DAY);
  seed.archive(toReview(NOW - 4 * DAY), NOW - DAY);
  // A flow's hidden block task is not on the board.
  seed.path(seed.task(project, agent, { parentTaskId: oldest.id }), [["review", NOW - 3 * DAY]]);
  // In review with no recorded entry: counted, not timed.
  const untimed = seed.task(project, agent, { status: "review" });
  db.query("DELETE FROM task_events WHERE task_id = ?1").run(untimed.id);

  test("counts the board's review column and times each stay from its last entry", () => {
    expect(reviewMetric(db, project.id, NOW)).toEqual({
      count: 4,
      medianMs: 3 * HOUR,
      longestMs: 2 * DAY,
      longest: { taskId: oldest.id, title: oldest.title },
      untimed: 1,
    });
  });

  test("an entry stamped after now is left out of the times, not counted as zero", () => {
    const later = seed.project();
    seed.path(seed.task(later, agent, { createdAt: NOW - DAY }), [
      ["working", NOW - DAY],
      ["review", NOW + HOUR],
    ]);
    const timed = seed.path(seed.task(later, agent, { createdAt: NOW - DAY }), [
      ["working", NOW - DAY],
      ["review", NOW - 2 * HOUR],
    ]);
    expect(reviewMetric(db, later.id, NOW)).toEqual({
      count: 2,
      medianMs: 2 * HOUR,
      longestMs: 2 * HOUR,
      longest: { taskId: timed.id, title: timed.title },
      untimed: 1,
    });
  });

  test("nothing in review has no durations", () => {
    expect(reviewMetric(db, seed.project().id, NOW)).toEqual({
      count: 0,
      medianMs: null,
      longestMs: null,
      longest: null,
      untimed: 0,
    });
  });
});

describe("first check rounds", () => {
  const db = freshDb();
  const seed = seeder(db);
  const project = seed.project();
  const x = seed.agent();
  const y = seed.agent();
  const checked = (agent: typeof x, ...results: Array<[number, boolean]>) => {
    const task = seed.task(project, agent);
    for (const [at, passed] of results) seed.check(task, at, passed);
  };
  checked(x, [NOW - DAY, false], [NOW - DAY + HOUR, true]);
  checked(x, [NOW - 2 * DAY, false]);
  checked(x, [NOW - 3 * DAY, false]);
  checked(x, [NOW - 4 * DAY, true]);
  // Its first check was before the period: not counted, even with a later one inside it.
  checked(x, [NOW - 10 * DAY, false], [NOW - DAY, true]);
  checked(y, [NOW - DAY, true]);
  checked(y, [NOW - 2 * DAY, true]);

  test("counts each task's first result, per agent", () => {
    const checks = checksMetric(db, { project: project.id, ...week });
    expect(checks.checked).toBe(6);
    expect(checks.failedFirst).toBe(3);
    expect(checks.byAgent).toEqual(
      expect.arrayContaining([
        { agentId: x.id, checked: 4, failedFirst: 3 },
        { agentId: y.id, checked: 2, failedFirst: 0 },
      ]),
    );
  });
});

describe("finished tasks", () => {
  const db = freshDb();
  const seed = seeder(db);
  const project = seed.project();
  const x = seed.agent();
  const y = seed.agent();

  // 450 tokens over three turns; one user turn after the first review.
  const f1 = seed.path(seed.task(project, x), [
    ["working", NOW - 5 * DAY],
    ["review", NOW - 5 * DAY + HOUR],
    ["working", NOW - 4 * DAY],
    ["review", NOW - 4 * DAY + HOUR],
    ["done", NOW - 3 * DAY],
  ]);
  seed.turn(f1, { startedAt: NOW - 5 * DAY, usage: usage(100) });
  seed.turn(f1, { startedAt: NOW - 4 * DAY, usage: usage(300) });
  seed.turn(f1, { startedAt: NOW - 4 * DAY + 30 * MINUTE, origin: "check", usage: usage(50) });
  // Some turns without usage: 200 is a lower bound. Two user turns after the first review.
  const f2 = seed.path(seed.task(project, x), [
    ["working", NOW - 3 * DAY],
    ["review", NOW - 3 * DAY + HOUR],
    ["working", NOW - 2 * DAY - 2 * HOUR],
    ["review", NOW - 2 * DAY - HOUR / 2],
    ["done", NOW - 2 * DAY],
  ]);
  seed.turn(f2, { startedAt: NOW - 3 * DAY });
  seed.turn(f2, { startedAt: NOW - 2 * DAY - 2 * HOUR, usage: usage(200) });
  seed.turn(f2, { startedAt: NOW - 2 * DAY - HOUR });
  // No usage at all, and never in review.
  const f3 = seed.path(seed.task(project, x), [
    ["working", NOW - DAY - HOUR],
    ["done", NOW - DAY],
  ]);
  seed.turn(f3, { startedAt: NOW - DAY - HOUR });
  // Done before the period.
  const old = seed.path(seed.task(project, x), [["done", NOW - 10 * DAY]]);
  seed.turn(old, { startedAt: NOW - 11 * DAY, usage: usage(5) });
  // Done, then taken up again: not finished.
  const reopened = seed.path(seed.task(project, x), [
    ["done", NOW - DAY],
    ["working", NOW - 12 * HOUR],
  ]);
  seed.turn(reopened, { startedAt: NOW - 12 * HOUR, usage: usage(7) });
  const f6 = seed.path(seed.task(project, y), [
    ["working", NOW - 2 * DAY],
    ["review", NOW - DAY - HOUR],
    ["done", NOW - DAY],
  ]);
  seed.turn(f6, { startedAt: NOW - 2 * DAY, usage: usage(1_000) });

  test("tokens count only reported usage; tasks without any are counted apart", () => {
    const finished = finishedMetric(db, { project: project.id, ...week });
    expect(finished).toMatchObject({
      finished: 4,
      withUsage: 3,
      withoutUsage: 1,
      partialUsage: 1,
      medianTokens: 450,
      reworkTasks: 3,
      reworkTurns: 3,
    });
    expect(finished.byAgent.find((a) => a.agentId === x.id)).toMatchObject({
      finished: 3,
      withUsage: 2,
      withoutUsage: 1,
      medianTokens: 325,
      reworkTasks: 2,
      reworkTurns: 3,
    });
    expect(finished.byAgent.find((a) => a.agentId === y.id)).toMatchObject({
      finished: 1,
      medianTokens: 1_000,
      reworkTasks: 1,
      reworkTurns: 0,
    });
  });

  test("no finished task means no median", () => {
    expect(finishedMetric(db, { project: seed.project().id, ...week })).toMatchObject({
      finished: 0,
      medianTokens: null,
    });
  });
});

describe("agents' records", () => {
  const db = freshDb();
  const seed = seeder(db);
  const one = seed.project();
  const two = seed.project();
  const z = seed.agent({ name: "Zed" });
  const idle = seed.agent({ name: "Idle" });
  const t1 = seed.path(seed.task(one, z), [
    ["working", NOW - 3 * DAY],
    ["review", NOW - 3 * DAY + HOUR],
    ["done", NOW - 2 * DAY],
  ]);
  const t2 = seed.path(seed.task(two, z), [
    ["working", NOW - 20 * DAY],
    ["review", NOW - 20 * DAY + HOUR],
    ["done", NOW - 19 * DAY],
  ]);
  seed.check(t1, NOW - 3 * DAY, true);
  seed.check(t2, NOW - 20 * DAY, false);
  seed.turn(t1, { startedAt: NOW - 3 * DAY, endedAt: NOW - 3 * DAY + MINUTE });
  seed.turn(t1, { startedAt: NOW - 3 * DAY, endedAt: NOW - 3 * DAY + 3 * MINUTE });
  seed.turn(t2, { startedAt: NOW - 20 * DAY, endedAt: NOW - 20 * DAY + 10 * MINUTE });
  seed.turn(t2, { startedAt: NOW - 20 * DAY, endedAt: NOW - 19 * DAY, status: "failed" });
  seed.turn(t2, { startedAt: NOW - 40 * DAY, endedAt: NOW - 40 * DAY + 2 * MINUTE });
  for (const outcome of ["allow", "allow", "reject", "none", "cancelled", "pending"] as const) {
    seed.permission(t1, NOW - 3 * DAY, outcome);
  }
  seed.permission(t2, NOW - 40 * DAY, "reject");

  test("reads every project over the period, per agent", () => {
    const records = agentRecordMetrics(db, periodOf(30, NOW));
    const zed = records.find((r) => r.agent.id === z.id);
    expect(zed).toMatchObject({
      finished: { finished: 2 },
      checks: { checked: 2, failedFirst: 1 },
      medianTurnMs: 3 * MINUTE,
      completedTurns: 3,
      permissionsAsked: 6,
      permissionsAllowed: 2,
      permissionsRefused: 2,
    });
    expect(records.find((r) => r.agent.id === idle.id)).toMatchObject({
      finished: { finished: 0, medianTokens: null },
      checks: { checked: 0, failedFirst: 0 },
      medianTurnMs: null,
      completedTurns: 0,
      permissionsAsked: 0,
    });
  });

  test("grouping stays linear: 40,000 turns of one agent take well under a second", () => {
    const busy = seed.agent({ name: "Busy" });
    const task = seed.task(one, busy, { createdAt: NOW - 2 * DAY });
    const turn = seed.turn(task, { startedAt: NOW - DAY });
    const insert = db.query(
      `INSERT INTO turns (id, session_id, origin, status, stop_reason, wake_depth, usage, started_at, ended_at)
       VALUES (?1, ?2, 'user', 'completed', NULL, 0, NULL, ?3, ?4)`,
    );
    db.transaction(() => {
      for (let i = 0; i < 40_000; i++)
        insert.run(newId(), turn.sessionId, NOW - DAY + i, NOW - DAY + i + 500);
    })();
    const started = performance.now();
    const busyRecord = agentRecordMetrics(db, periodOf(30, NOW)).find(
      (r) => r.agent.id === busy.id,
    );
    expect(performance.now() - started).toBeLessThan(500);
    expect(busyRecord?.completedTurns).toBe(40_001);
  });

  test("a turn that ends before it starts is left out of turn times and counted", () => {
    const skewed = seed.agent({ name: "Skew" });
    const task = seed.task(one, skewed, { createdAt: NOW - DAY });
    seed.turn(task, { startedAt: NOW - HOUR, endedAt: NOW - HOUR - 5 * MINUTE });
    seed.turn(task, { startedAt: NOW - HOUR, endedAt: NOW - HOUR + 2 * MINUTE });
    const record = agentRecordMetrics(db, periodOf(30, NOW)).find((r) => r.agent.id === skewed.id);
    expect(record).toMatchObject({ medianTurnMs: 2 * MINUTE, completedTurns: 1, untimedTurns: 1 });
  });

  test("a shorter period leaves the older work out", () => {
    const zed = agentRecordMetrics(db, periodOf(7, NOW)).find((r) => r.agent.id === z.id);
    expect(zed).toMatchObject({
      finished: { finished: 1 },
      checks: { checked: 1, failedFirst: 0 },
      medianTurnMs: 2 * MINUTE,
    });
  });
});

describe("files changed by more than one active task", () => {
  const db = freshDb();
  const seed = seeder(db);
  const agent = seed.agent();
  let project: Project;
  let first: Task;
  let second: Task;
  let baseSha = "";
  const inWorktree = (path: string, createdAt: number) => ({
    isolation: "worktree" as const,
    worktreePath: path,
    baseSha,
    createdAt,
  });

  beforeAll(async () => {
    const repo = await makeRepo({ "README.md": "hello\n", "src/a.ts": "a\n", "src/b.ts": "b\n" });
    dirs.push(repo);
    baseSha = (await gitOk(repo, ["rev-parse", "HEAD"])).trim();
    const worktree = async (name: string, files: Record<string, string>) => {
      const parent = makeTempDir("vataha-wt-");
      dirs.push(parent);
      const path = join(parent, name);
      await gitOk(repo, ["worktree", "add", "-q", "-b", `vataha/${name}`, path, baseSha]);
      writeFiles(path, files);
      return path;
    };
    const one = await worktree("one", { "src/a.ts": "one\n", "only-one.md": "x\n" });
    const two = await worktree("two", { "src/a.ts": "two\n", "src/b.ts": "two\n" });
    const three = await worktree("three", { "src/b.ts": "three\n" });

    project = seed.project({ path: repo });
    first = seed.task(project, agent, { ...inWorktree(one, NOW - 2 * DAY), status: "working" });
    second = seed.task(project, agent, { ...inWorktree(two, NOW - DAY), status: "review" });
    // A flow block in the first task's worktree: the same workspace, compared once.
    seed.task(project, agent, {
      ...inWorktree(one, NOW - DAY),
      status: "working",
      parentTaskId: first.id,
    });
    // Done and archived tasks are not active.
    seed.task(project, agent, { ...inWorktree(three, NOW - DAY), status: "done" });
    const gone = seed.task(project, agent, { ...inWorktree(three, NOW - DAY), status: "working" });
    seed.archive(gone, NOW - HOUR);
  });

  test("finds the pair and the files both changed", async () => {
    expect(await overlapMetric(db, project.id)).toEqual({
      pairs: [
        {
          a: { taskId: first.id, title: first.title },
          b: { taskId: second.id, title: second.title },
          files: ["src/a.ts"],
        },
      ],
      compared: 2,
      unread: 0,
    });
  });

  test("reads at most the cap, and says what it did not read", async () => {
    expect(await overlapMetric(db, project.id, { maxTasks: 1 })).toEqual({
      pairs: [],
      compared: 1,
      unread: 1,
    });
  });

  test("a deadline that has already passed starts no git", async () => {
    const spawn = spyOn(Bun, "spawn");
    try {
      expect(await overlapMetric(db, project.id, { timeoutMs: 0 })).toEqual({
        pairs: [],
        compared: 0,
        unread: 2,
      });
      expect(spawn).not.toHaveBeenCalled();
    } finally {
      spawn.mockRestore();
    }
  });

  test("a worktree git cannot read is counted as unread", async () => {
    const broken = seed.project();
    const notRepo = makeTempDir("vataha-not-repo-");
    dirs.push(notRepo);
    seed.task(broken, agent, { ...inWorktree(notRepo, NOW - DAY), status: "working" });
    expect(await overlapMetric(db, broken.id)).toEqual({ pairs: [], compared: 0, unread: 1 });
  });

  test("project metrics put it all together, or are null for an unknown project", async () => {
    const metrics = await projectMetrics(db, project.id, periodOf(7, NOW));
    expect(metrics?.overlap.pairs).toHaveLength(1);
    expect(metrics?.hasCheckCommand).toBe(true);
    expect(await projectMetrics(db, "nosuchproject", periodOf(7, NOW))).toBeNull();
  });
  /** A repository of its own with a project on it; worktrees and tasks made in it. */
  const scene = async () => {
    const repo = await makeRepo({ "src/a.ts": "a\n" });
    dirs.push(repo);
    const sha = (await gitOk(repo, ["rev-parse", "HEAD"])).trim();
    const scenery = seed.project({ path: repo });
    return {
      repo,
      project: scenery,
      worktree: async (name: string, files: Record<string, string>) => {
        const parent = makeTempDir("vataha-wt-");
        dirs.push(parent);
        const path = join(parent, name);
        await gitOk(repo, ["worktree", "add", "-q", "-b", `vataha/${name}`, path, sha]);
        writeFiles(path, files);
        return path;
      },
      task: (path: string, fields: Partial<Task> = {}) =>
        seed.task(scenery, agent, {
          isolation: "worktree",
          worktreePath: path,
          baseSha: sha,
          status: "working",
          createdAt: NOW - DAY,
          ...fields,
        }),
    };
  };
  const pairOf = (a: Task, b: Task, files: string[]) => ({
    a: { taskId: a.id, title: a.title },
    b: { taskId: b.id, title: b.title },
    files,
  });

  test("a flow's worktree counts under its card, whichever block was active last", async () => {
    const { project: p, worktree, task } = await scene();
    const flow = await worktree("flow", { "src/a.ts": "flow\n" });
    const card = task(flow, { kind: "flow", status: "todo", createdAt: NOW - 2 * DAY });
    task(flow, { parentTaskId: card.id, updatedAt: NOW - 2 * HOUR });
    const later = task(flow, { parentTaskId: card.id, updatedAt: NOW - 3 * HOUR });
    const solo = task(await worktree("solo", { "src/a.ts": "solo\n" }));
    const expected = [pairOf(card, solo, ["src/a.ts"])];
    expect((await overlapMetric(db, p.id)).pairs).toEqual(expected);
    db.query("UPDATE tasks SET updated_at = ?1 WHERE id = ?2").run(NOW - HOUR, later.id);
    expect((await overlapMetric(db, p.id)).pairs).toEqual(expected);
  });

  test("a race's contenders are never paired with each other, only shown as their card", async () => {
    const { project: p, worktree, task } = await scene();
    const card = task(await worktree("card", {}), { kind: "flow", createdAt: NOW - 2 * DAY });
    for (const name of ["c1", "c2"]) {
      task(await worktree(name, { "src/a.ts": `${name}\n` }), { parentTaskId: card.id });
    }
    expect(await overlapMetric(db, p.id)).toEqual({ pairs: [], compared: 3, unread: 0 });
    const solo = task(await worktree("solo", { "src/a.ts": "solo\n" }));
    expect((await overlapMetric(db, p.id)).pairs).toEqual([pairOf(card, solo, ["src/a.ts"])]);
  });

  test("names that differ only by case are one file where the volume ignores case", async () => {
    const { repo, project: p, worktree, task } = await scene();
    task(await worktree("upper", { "Notes.md": "one\n" }));
    task(await worktree("lower", { "notes.md": "two\n" }));
    const metric = await overlapMetric(db, p.id);
    expect(metric.compared).toBe(2);
    expect(metric.pairs).toHaveLength(ignoresCase(repo) ? 1 : 0);
  });

  test("stops git at the deadline, and calls that overlap share one read per worktree", async () => {
    // A stand-in git that logs its pid and never ends on its own; compiled, so it runs as
    // git.exe on Windows too.
    const bin = makeTempDir("vataha-slowgit-");
    dirs.push(bin);
    const log = join(bin, "pids.txt");
    writeFileSync(log, "");
    const source = join(bin, "slow-git.ts");
    writeFileSync(
      source,
      `import { appendFileSync } from "node:fs";
appendFileSync(${JSON.stringify(log)}, process.pid + "\\n");
setTimeout(() => {}, 60_000);
`,
    );
    const exe = join(bin, process.platform === "win32" ? "git.exe" : "git");
    // In `bin`: the compiler leaves a temporary file in its working folder.
    const built = Bun.spawnSync(
      [process.execPath, "build", "--compile", source, "--outfile", exe],
      { cwd: bin },
    );
    if (built.exitCode !== 0) throw new Error(built.stderr.toString());
    const logged = () =>
      readFileSync(log, "utf8")
        .split("\n")
        .filter((line) => line !== "")
        .map(Number);

    // The deadline is fired by hand, once every git has started, not by the wall clock.
    const deadlines: (() => void)[] = [];
    let cancelled = 0;
    const atDeadline = (stop: () => void, ms: number) => {
      expect(ms).toBe(300);
      deadlines.push(stop);
      return () => {
        cancelled += 1;
      };
    };
    const PATH = process.env.PATH;
    process.env.PATH = `${bin}${delimiter}${PATH ?? ""}`;
    try {
      let settled = false;
      const both = Promise.all([
        overlapMetric(db, project.id, { timeoutMs: 300, atDeadline }),
        overlapMetric(db, project.id, { timeoutMs: 300, atDeadline }),
      ]).finally(() => {
        settled = true;
      });
      // Two worktrees, two git commands each: four, shared by both calls.
      while (logged().length < 4) await Bun.sleep(20);
      expect(settled).toBe(false);
      expect(deadlines).toHaveLength(2);
      // Only the first call's deadline: the second call ends with it, since it shares the reads.
      deadlines[0]?.();
      expect((await both).map((m) => m.unread)).toEqual([2, 2]);
      expect(cancelled).toBe(2);
      const pids = logged();
      expect(pids).toHaveLength(4);
      expect(pids.filter(isProcessRunning)).toEqual([]);
    } finally {
      process.env.PATH = PATH;
    }
  }, 30_000);
});

describe("query plans", () => {
  test("items, turns and task_events are read only by their task, session or id", async () => {
    const db = freshDb();
    const seed = seeder(db);
    const project = seed.project();
    const agent = seed.agent();
    const task = seed.path(seed.task(project, agent, { createdAt: NOW - DAY }), [
      ["working", NOW - DAY],
      ["review", NOW - HOUR],
    ]);
    seed.turn(task, { startedAt: NOW - DAY });
    seed.check(task, NOW - HOUR, true);
    seed.permission(task, NOW - DAY, "allow");

    // Every query the metrics run, with the values they ran with.
    const ran = new Map<string, unknown>();
    const query = db.query.bind(db);
    const spy = (sql: string) => {
      const statement = query(sql);
      const all = statement.all.bind(statement);
      return Object.assign(statement, {
        all: (...values: Parameters<typeof all>) => {
          ran.set(sql, values[0]);
          return all(...values);
        },
      });
    };
    db.query = spy as typeof db.query;
    try {
      await projectMetrics(db, project.id, periodOf(7, NOW));
      agentRecordMetrics(db, periodOf(30, NOW));
    } finally {
      db.query = query;
    }

    expect(ran.size).toBeGreaterThan(8);
    for (const [sql, values] of ran) {
      // The names these tables go by in this query.
      const large = new Set(["items", "turns", "task_events"]);
      for (const m of sql.matchAll(/\b(items|turns|task_events)\s+(?:AS\s+)?(\w+)/gi)) {
        if (m[2] && !/^(ON|WHERE|JOIN|CROSS)$/i.test(m[2])) large.add(m[2]);
      }
      const plan = db
        .query<{ detail: string }, SQLQueryBindings[]>(`EXPLAIN QUERY PLAN ${sql}`)
        .all(...(values === undefined ? [] : [values as SQLQueryBindings]))
        .map((row) => row.detail);
      // A large table is only ever reached through its owner: a session, a task or a row id.
      // Anything else (a scan, or an index on status) reads rows of other tasks too.
      const scans = plan.filter(
        (d) =>
          large.has(/^(?:SCAN|SEARCH) (\w+)/.exec(d)?.[1] ?? "") &&
          !/\((session_id|task_id|rowid)=\?/.test(d),
      );
      expect({ sql, scans }).toEqual({ sql, scans: [] });
    }
  });
});
