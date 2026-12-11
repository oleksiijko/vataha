import { join } from "node:path";
import type { ProjectSettings } from "@shared/config";
import type { Assembly, DroppedLines, Landing, Project, Session, Task } from "@shared/contracts";
import { CHECK_OUTPUT_TAIL_BYTES, LANDING_ATTEMPTS } from "@shared/limits";
import type { Bus } from "../bus";
import { planCopies } from "../config/copy-files";
import { defaultSettings } from "../config/project-file";
import { type Db, transaction } from "../db/db";
import {
  getAssemblyRecord,
  getProject,
  getSession,
  getTask,
  listAssemblyRecords,
  listPartRecords,
} from "../db/rows";
import { HttpError } from "../http/server";
import { runShellCommand, type ShellResult } from "../platform/shell";
import type { Rooms } from "../rooms/rooms";
import type { AssemblyHooks, TaskRuntime } from "../tasks/types";
import {
  changedNames,
  gitOk,
  headOf,
  mergeBase,
  repoOf,
  resolveCommit,
  uncommittedFiles,
  withoutRepoVariables,
} from "../workspaces/git";
import * as git from "./git";
import { assemblyStore } from "./store";
import * as text from "./text";
import { getAssembly } from "./view";

export interface AssemblyDeps {
  db: Db;
  bus: Bus;
  tasks: TaskRuntime;
  rooms: Rooms;
  dataDir: string;
  settingsFor?: (project: Project) => ProjectSettings;
}

interface RunningLanding {
  done: Promise<void>;
  release(): void;
}

const refusal = (message: string) => new HttpError(409, message);
const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

export function createAssemblyService(deps: AssemblyDeps) {
  const { db, bus, tasks, rooms } = deps;
  const store = assemblyStore(db);
  const settingsFor = deps.settingsFor ?? defaultSettings;
  const noHooks = join(deps.dataDir, "assembly-no-hooks");
  const workers = new Map<string, Promise<void>>();
  const running = new Map<string, RunningLanding>();
  const pending = new Set<Promise<void>>();
  const stopping = new Set<string>();
  const commands = new Set<AbortController>();
  let disposed = false;

  function card(id: string): Task {
    store.assembly(id);
    const value = getTask(db, id);
    if (!value) throw new HttpError(404, "No such assembly.");
    return value;
  }

  function get(id: string): Assembly {
    const value = getAssembly(db, id);
    if (!value) throw new HttpError(404, "No such assembly.");
    return value;
  }

  function partTask(assemblyId: string, partId: string): Task {
    const task = getTask(db, partId);
    if (!task || task.parentTaskId !== assemblyId || !store.part(partId)) {
      throw new HttpError(404, "No such part of this assembly.");
    }
    return task;
  }

  function projectOf(task: Task): Project {
    const project = getProject(db, task.projectId);
    if (!project) throw new HttpError(404, "The project no longer exists.");
    return project;
  }

  function announce(id: string): void {
    if (!getAssemblyRecord(db, id)) return;
    const current = store.assembly(id);
    store.saveAssembly(id, { updatedAt: Math.max(Date.now(), current.updatedAt + 1) });
    bus.emit("assembly.updated", { assembly: get(id) });
  }

  function log(id: number, patch: Partial<Landing>): Landing {
    const landing = store.saveLanding(id, patch);
    bus.emit("landing.updated", { landing });
    announce(landing.assemblyId);
    return landing;
  }

  function hold(taskId: string, detail: string): void {
    if (!getTask(db, taskId)) return;
    tasks.setByAssembly(taskId, {
      status: "needs_you",
      attention: { kind: "landing", detail },
      activity: null,
    });
  }

  function background(work: Promise<void>, taskId: string): void {
    const caught = work.catch((error: unknown) => {
      console.error(`[assembly] ${taskId}:`, error);
      hold(
        taskId,
        `Integration could not continue: ${messageOf(error)} Retry after fixing the problem.`,
      );
    });
    pending.add(caught);
    void caught.then(() => pending.delete(caught));
  }

  async function cwdOf(task: Task): Promise<string> {
    if (!task.worktreePath) throw refusal("Start the part before landing its work.");
    const repo = await repoOf(projectOf(task).path);
    if (!repo) throw refusal("The project is no longer a git repository.");
    return join(task.worktreePath, repo.prefix);
  }

  async function copiedPaths(task: Task): Promise<string[]> {
    const project = projectOf(task);
    const patterns = settingsFor(project).copyFiles;
    if (patterns.length === 0) return [];
    const repo = await repoOf(project.path);
    if (!repo) throw refusal("The project is no longer a git repository.");
    const tracked = new Set(
      (await gitOk(project.path, ["ls-files", "--cached", "-z"])).split("\0"),
    );
    return planCopies(project.path, patterns)
      .planned.filter((file) => !tracked.has(file.rel))
      .map((file) => repo.prefix + file.rel);
  }

  async function dirtyFiles(task: Task): Promise<string[]> {
    if (!task.worktreePath) return [];
    const outputs = store.part(task.id)?.checkOutputs ?? [];
    const excluded = [...outputs, ...(await copiedPaths(task))];
    const untracked = await git.untrackedEntries(task.worktreePath);
    return (await uncommittedFiles(task.worktreePath)).filter(
      (path) => !(git.coveredBy(path, excluded) && git.coveredBy(path, untracked)),
    );
  }

  async function refreshPart(task: Task): Promise<number> {
    if (!task.parentTaskId || !task.worktreePath || !store.part(task.id)) return 0;
    const count = await git.commitsAhead(
      task.worktreePath,
      store.assembly(task.parentTaskId).verifiedTip,
    );
    store.savePart(task.id, { pendingCommits: count });
    return count;
  }

  async function aroundPartCheck<T>(task: Task, cwd: string, run: () => Promise<T>): Promise<T> {
    const root = task.worktreePath ?? cwd;
    const before = await git.untrackedEntries(root);
    try {
      return await run();
    } finally {
      const part = store.part(task.id);
      if (part) {
        const added = (await git.untrackedEntries(root)).filter(
          (path) => !git.coveredBy(path, before),
        );
        store.savePart(task.id, { checkOutputs: [...new Set([...part.checkOutputs, ...added])] });
        if (task.parentTaskId) announce(task.parentTaskId);
      }
    }
  }

  async function check(task: Task, twice: boolean): Promise<ShellResult | null> {
    const assemblyId = task.kind === "assembly" ? task.id : task.parentTaskId;
    if (!assemblyId) throw new Error("A check needs an assembly");
    const settings = settingsFor(projectOf(task));
    if (store.assembly(assemblyId).checksMode === "none" || settings.checkCommand === null)
      return null;
    const cwd = await cwdOf(task);
    const controller = new AbortController();
    commands.add(controller);
    try {
      const run = () =>
        runShellCommand(settings.checkCommand ?? "", {
          cwd,
          env: withoutRepoVariables(),
          timeoutMs: settings.limits.checkTimeoutMs,
          tailBytes: CHECK_OUTPUT_TAIL_BYTES,
          signal: controller.signal,
        });
      const once = () => (task.kind === "assembly" ? run() : aroundPartCheck(task, cwd, run));
      let outcome = await once();
      if (twice && outcome.exitCode !== 0 && !outcome.aborted) outcome = await once();
      if (outcome.aborted) throw new Error("The integration check was interrupted.");
      return outcome;
    } finally {
      commands.delete(controller);
    }
  }

  function landedSince(assemblyId: string, tip: string | null): text.LandedPart[] {
    return store
      .landedSince(assemblyId, tip)
      .map((l) => ({ title: l.kind === "base" ? "Base update" : l.partTitle, files: l.files }));
  }

  async function sync(task: Task, tip: string): Promise<git.MergeOutcome> {
    const root = task.worktreePath;
    if (!root) throw refusal("The part has no workspace.");
    const before = await headOf(root);
    if (!before) throw refusal("The part has no commit.");
    // A crash can abort only this exact merge. Keep the marker if merge/abort itself fails.
    store.savePart(task.id, { merging: tip });
    const result = await git.mergeInto(root, tip, "Sync integrated work", noHooks);
    store.savePart(task.id, { merging: null });
    if (result.outcome !== "clean") return result;
    await git.updateSubmodules(root);
    const part = store.part(task.id);
    if (!part) throw new Error("The part was removed while syncing");
    const own = result.head !== before && result.head !== tip ? [result.head] : [];
    store.savePart(task.id, {
      lastSyncedTip: tip,
      approvedMerges: [...new Set([...part.approvedMerges, ...own])],
    });
    tasks.setByAssembly(task.id, { baseSha: tip });
    return result;
  }

  async function resolution(
    task: Task,
    tip: string,
  ): Promise<{ merges: string[]; drops: DroppedLines[] }> {
    const part = store.part(task.id);
    const root = task.worktreePath;
    if (!part || !root || !task.parentTaskId) throw new Error("Missing part workspace");
    const merges: string[] = [];
    const drops: DroppedLines[] = [];
    const supported = await git.hasRemergeDiff(root);
    for (const sha of await git.mergeCommitsSince(root, tip)) {
      if (part.approvedMerges.includes(sha)) continue;
      const parents = (await gitOk(root, ["rev-list", "--parents", "-n", "1", sha]))
        .trim()
        .split(/\s+/);
      const integration = parents[2];
      if (!integration || !(await git.isAncestor(root, integration, tip))) continue;
      if (!supported) {
        merges.push(sha);
        continue;
      }
      const removed = git.droppedIntegrationLines(await git.remergeDiff(root, sha));
      if (removed.length === 0) continue;
      merges.push(sha);
      for (const file of removed) {
        const owner = store
          .landedSince(task.parentTaskId, null)
          .findLast((l) => l.files.includes(file.path));
        drops.push({
          path: file.path,
          lines: file.lines.map((line) => line.slice(0, 1000)).slice(0, 100),
          landedBy: owner
            ? {
                taskId: owner.partId,
                title: owner.kind === "base" ? "Base update" : owner.partTitle,
              }
            : null,
        });
      }
    }
    return { merges, drops: drops.slice(0, 50) };
  }

  async function preconditions(task: Task, tip: string): Promise<string | null> {
    const root = task.worktreePath;
    if (!root || !task.branch) return "Start the part before landing its work.";
    const branch = await git.currentBranch(root);
    if (branch !== task.branch) return text.driftText(branch, task.branch);
    let operation = await git.operationInProgress(root);
    for (let retry = 0; operation?.includes("index.lock") && retry < 2; retry++) {
      await Bun.sleep(300 * (retry + 1));
      operation = await git.operationInProgress(root);
    }
    if (operation) return `Finish ${operation} in the part's workspace, then try landing again.`;
    const dirty = await dirtyFiles(task);
    if (dirty.length > 0) return text.COMMIT_REQUEST;
    const markers = await git.leftoverMarkers(root, tip);
    if (markers.length > 0)
      return `Remove the leftover conflict markers in ${markers.join(", ")}, commit, and land again.`;
    const part = store.part(task.id);
    if (part?.landedSha && !(await git.isAncestor(root, part.landedSha, "HEAD"))) {
      hold(task.id, text.REWRITTEN_TEXT);
      return text.REWRITTEN_TEXT;
    }
    return null;
  }

  function fail(
    landing: Landing,
    status: "conflict" | "checks_failed",
    detail: string,
    patch: Partial<Landing>,
  ): string | null {
    if (!landing.partId) return null;
    const part = store.part(landing.partId);
    if (!part) return null;
    const previous = store.lastFailure(landing.partId);
    const counted = previous === null || previous.tipBefore === landing.tipBefore;
    const attempts = counted ? part.attempts + 1 : 0;
    store.savePart(landing.partId, { attempts });
    log(landing.id, { ...patch, status, counted, detail, endedAt: Date.now() });
    if (attempts >= LANDING_ATTEMPTS) {
      hold(landing.partId, text.attemptsText(detail));
      return null;
    }
    return detail;
  }

  async function advance(landing: Landing, head: string, files: string[]): Promise<void> {
    const assembly = get(landing.assemblyId);
    const next = await git.landingCommit(
      assembly.folder,
      await git.treeOf(assembly.folder, head),
      [assembly.verifiedTip, head],
      `Land ${landing.partTitle}`,
      noHooks,
    );
    // Persist the checked candidate before CAS, allowing recovery to distinguish our commit
    // from an unrelated external commit with the same first parent.
    log(landing.id, { partHead: head, tipAfter: next, files });
    if (
      !(await git.compareAndSwap(
        assembly.folder,
        assembly.integrationBranch,
        next,
        assembly.verifiedTip,
      ))
    )
      throw refusal(text.CAS_TEXT);
    transaction(db, () => {
      store.saveAssembly(assembly.taskId, {
        verifiedTip: next,
        tipCheck: {
          status:
            assembly.checksMode === "combined" &&
            settingsFor(projectOf(card(assembly.taskId))).checkCommand
              ? "passed"
              : "none",
          sha: next,
          summary: null,
          at: Date.now(),
        },
      });
      if (landing.partId)
        store.savePart(landing.partId, {
          landedSha: head,
          pendingCommits: 0,
          attempts: 0,
          commitAsked: false,
        });
      store.saveLanding(landing.id, { status: "landed", endedAt: Date.now() });
    });
    await git.detachAt(assembly.folder, next);
    await git.updateSubmodules(assembly.folder);
    if (git.touchesManifest(files)) await setupIntegration(card(assembly.taskId));
    log(landing.id, {});
    post(assembly.taskId, text.landedPost(landing.partTitle, files));
  }

  function post(assemblyId: string, message: string): void {
    const task = card(assemblyId);
    const roomId =
      task.roomId ??
      listPartRecords(db, assemblyId)
        .map((p) => getTask(db, p.taskId)?.roomId)
        .find((id) => id != null);
    if (roomId) rooms.post(roomId, { sender: "system", text: message, mentions: [], depth: 0 });
  }

  async function setupIntegration(task: Task): Promise<void> {
    const settings = settingsFor(projectOf(task));
    if (!settings.setupCommand) return;
    const controller = new AbortController();
    commands.add(controller);
    try {
      const outcome = await runShellCommand(settings.setupCommand, {
        cwd: await cwdOf(task),
        env: withoutRepoVariables(),
        timeoutMs: settings.limits.checkTimeoutMs,
        tailBytes: CHECK_OUTPUT_TAIL_BYTES,
        signal: controller.signal,
      });
      if (outcome.exitCode !== 0)
        throw refusal(
          `Integration setup failed. Fix the setup command and retry.\n${outcome.outputTail}`,
        );
    } finally {
      commands.delete(controller);
    }
  }

  async function runPart(queued: Landing): Promise<string | null> {
    if (!queued.partId) throw refusal("The part was removed.");
    const task = partTask(queued.assemblyId, queued.partId);
    const part = store.part(task.id);
    const assembly = get(queued.assemblyId);
    const landing = log(queued.id, {
      status: "running",
      startedAt: Date.now(),
      tipBefore: assembly.verifiedTip,
    });
    const problem = await preconditions(task, assembly.verifiedTip);
    if (problem) {
      log(landing.id, { status: "refused", detail: problem, endedAt: Date.now() });
      if (problem === text.COMMIT_REQUEST && !part?.commitAsked) {
        store.savePart(task.id, { commitAsked: true });
        return problem;
      }
      return null;
    }
    store.savePart(task.id, { commitAsked: false });
    if ((await refreshPart(task)) === 0) {
      log(landing.id, {
        status: "skipped",
        detail: "No new commits to land.",
        endedAt: Date.now(),
      });
      return null;
    }
    const recent = landedSince(assembly.taskId, part?.lastSyncedTip ?? null);
    const merged = await sync(task, assembly.verifiedTip);
    if (merged.outcome === "conflict")
      return fail(
        landing,
        "conflict",
        text.conflictText(merged.files, assembly.integrationBranch, recent),
        { conflictFiles: merged.files },
      );
    if (merged.outcome === "refused") throw refusal(merged.reason);
    const guard = await resolution(task, assembly.verifiedTip);
    if (guard.merges.length > 0) {
      const detail =
        guard.drops.length > 0
          ? text.droppedText(
              guard.drops.map((d) => ({ path: d.path, landedBy: d.landedBy?.title ?? null })),
            )
          : "This git version cannot inspect the conflict resolution. Approve it before landing.";
      log(landing.id, {
        status: "held_resolution",
        partHead: merged.head,
        droppedLines: guard.drops,
        detail,
        endedAt: Date.now(),
      });
      hold(task.id, detail);
      return null;
    }
    const result = await check(task, true);
    if (result && result.exitCode !== 0)
      return fail(landing, "checks_failed", text.checkFailureText(result.outputTail, recent), {
        partHead: merged.head,
        checkTail: result.outputTail,
      });
    // User commands can change tracked files or HEAD. Only the exact clean tree checked may land.
    if (
      (await headOf(task.worktreePath ?? "")) !== merged.head ||
      (await dirtyFiles(task)).length > 0
    )
      throw refusal(
        "The check changed the part's files or commit. Commit those changes and land again.",
      );
    await advance(
      landing,
      merged.head,
      await git.filesBetween(assembly.folder, assembly.verifiedTip, merged.head),
    );
    return null;
  }

  function kick(assemblyId: string): void {
    if (disposed || workers.has(assemblyId) || stopping.has(assemblyId)) return;
    // Reserve the assembly before yielding; there is exactly one consumer of its SQL queue.
    const work = Promise.resolve()
      .then(async () => {
        for (;;) {
          if (disposed || stopping.has(assemblyId) || !getAssemblyRecord(db, assemblyId)) return;
          if (get(assemblyId).paused || card(assemblyId).archivedAt !== null) return;
          const next = store.open(assemblyId).find((l) => l.status === "queued");
          if (!next) return;
          const task = next.partId ? getTask(db, next.partId) : null;
          if (
            !task ||
            task.archivedAt !== null ||
            store.part(task.id)?.excluded ||
            stopping.has(task.id)
          ) {
            log(next.id, {
              status: "skipped",
              detail: "The part was removed or excluded.",
              endedAt: Date.now(),
            });
            continue;
          }
          if (tasks.isActive(task.id)) {
            log(next.id, {
              status: "skipped",
              detail: "The part is running; its next completed turn will queue it again.",
              endedAt: Date.now(),
            });
            continue;
          }
          // No await may separate isActive above from this reservation. beforeTurn waits on it.
          const held = Promise.withResolvers<void>();
          running.set(task.id, { done: held.promise, release: held.resolve });
          let followup: string | null = null;
          try {
            followup = await runPart(next);
          } catch (error) {
            if (store.landing(next.id).status === "landed") {
              hold(
                assemblyId,
                `The work landed, but the integration folder needs attention: ${messageOf(error)}`,
              );
            } else {
              log(next.id, { status: "refused", detail: messageOf(error), endedAt: Date.now() });
              if (messageOf(error) === text.CAS_TEXT) hold(assemblyId, text.CAS_TEXT);
            }
          } finally {
            running.delete(task.id);
            held.resolve();
          }
          if (followup && !disposed && !stopping.has(task.id)) {
            try {
              await tasks.sendFromAssembly(task.id, followup);
            } catch (error) {
              hold(task.id, `The landing result could not reach the agent: ${messageOf(error)}`);
            }
          }
          if (store.landing(next.id).status === "landed") await startDependents(assemblyId);
        }
      })
      .catch((error: unknown) => {
        console.error(`[assembly] worker ${assemblyId}:`, error);
        hold(assemblyId, `Integration stopped: ${messageOf(error)}`);
      })
      .finally(() => workers.delete(assemblyId));
    workers.set(assemblyId, work);
  }

  async function queuePart(assemblyId: string, partId: string): Promise<void> {
    const task = partTask(assemblyId, partId);
    if (
      disposed ||
      stopping.has(partId) ||
      stopping.has(assemblyId) ||
      task.archivedAt !== null ||
      card(assemblyId).archivedAt !== null ||
      store.part(partId)?.excluded
    )
      return;
    if (!task.worktreePath) throw refusal("Start the part before landing its work.");
    const count = await refreshPart(task);
    if (count === 0 && (await dirtyFiles(task)).length === 0) {
      announce(assemblyId);
      return;
    }
    if (store.open(assemblyId).some((l) => l.partId === partId)) return;
    const landing = store.enqueue(assemblyId, task);
    bus.emit("landing.updated", { landing });
    announce(assemblyId);
    kick(assemblyId);
  }

  async function startDependents(assemblyId: string): Promise<void> {
    for (const part of get(assemblyId).parts) {
      const task = getTask(db, part.taskId);
      if (
        !task ||
        task.archivedAt !== null ||
        task.status !== "todo" ||
        part.excluded ||
        part.dependsOn.length === 0 ||
        part.waitingFor.length > 0 ||
        part.removedDependencies.length > 0
      )
        continue;
      try {
        await tasks.begin(task.id).done;
      } catch (error) {
        hold(task.id, `The dependent part could not start: ${messageOf(error)}`);
      }
    }
  }

  async function overlap(assemblyId: string, endedId: string): Promise<void> {
    const assembly = get(assemblyId);
    const candidates = assembly.parts.flatMap((p) => {
      const task = getTask(db, p.taskId);
      return task?.worktreePath &&
        !p.excluded &&
        task.archivedAt === null &&
        (task.id === endedId || tasks.isActive(task.id))
        ? [task]
        : [];
    });
    const changes = await Promise.all(
      candidates.map(async (task) => {
        const root = task.worktreePath ?? "";
        const base = await mergeBase(root, "HEAD", assembly.verifiedTip);
        return { task, paths: await changedNames(root, base) };
      }),
    );
    for (const [index, a] of changes.entries())
      for (const b of changes.slice(index + 1)) {
        const ids = [a.task.id, b.task.id].sort();
        for (const path of a.paths.filter((file) => b.paths.includes(file))) {
          const added = db
            .query(
              "INSERT OR IGNORE INTO assembly_overlaps (assembly_id,part_a,part_b,path,created_at) VALUES (?1,?2,?3,?4,?5)",
            )
            .run(assemblyId, ids[0] ?? "", ids[1] ?? "", path, Date.now());
          if (added.changes === 0) continue;
          for (const task of [a.task, b.task]) {
            const part = store.part(task.id);
            if (part)
              store.savePart(task.id, {
                nextPromptLines: [
                  ...part.nextPromptLines,
                  text.overlapText(a.task.title, b.task.title, path),
                ],
              });
          }
        }
      }
    announce(assemblyId);
  }

  const off = bus.on("turn.updated", ({ turn }) => {
    if (turn.status === "running") return;
    const session = getSession(db, turn.sessionId);
    const task = session?.taskId ? getTask(db, session.taskId) : null;
    if (task?.parentTaskId && store.part(task.id))
      background(overlap(task.parentTaskId, task.id), task.id);
  });

  const hooks: AssemblyHooks = {
    isPart: (task) => task.parentTaskId !== null && store.part(task.id) !== null,
    partStarting(task) {
      const assembly = get(task.parentTaskId ?? "");
      const part = assembly.parts.find((p) => p.taskId === task.id);
      if (!part) throw refusal("No such part.");
      if (
        assembly.checksMode === "combined" &&
        ["running", "failed"].includes(assembly.tipCheck.status)
      )
        throw refusal(text.baseFailsText(assembly.baseBranch));
      if (part.removedDependencies.length > 0)
        throw refusal(
          `Blocked: ${part.removedDependencies.map((d) => d.title).join(", ")} was removed. Start anyway or remove the dependency.`,
        );
      if (part.waitingFor.length > 0)
        throw refusal(
          `Waiting for ${part.waitingFor.map((id) => getTask(db, id)?.title ?? "a part").join(", ")} to land.`,
        );
      store.savePart(task.id, { lastSyncedTip: assembly.verifiedTip });
      return assembly.verifiedTip;
    },
    aroundPartCheck,
    partReady(taskId) {
      const task = getTask(db, taskId);
      if (task?.parentTaskId && store.part(taskId))
        background(queuePart(task.parentTaskId, taskId), taskId);
    },
    beforeDone(task) {
      const part = store.part(task.id);
      if (
        part &&
        !part.excluded &&
        (part.pendingCommits > 0 ||
          store.open(task.parentTaskId ?? "").some((l) => l.partId === task.id))
      )
        throw refusal("This part has work that has not landed. Land now or exclude it.");
      if (
        task.kind === "assembly" &&
        get(task.id).parts.some(
          (p) => !p.excluded && (p.landedSha === null || p.pendingCommits > 0),
        )
      )
        throw refusal("Land or exclude every part before finishing the assembly.");
    },
    async settle(taskId) {
      stopping.add(taskId);
      await running.get(taskId)?.done;
      await workers.get(taskId);
    },
  };

  return {
    ...hooks,
    get,
    async land(assemblyId: string, partId: string): Promise<Assembly> {
      await queuePart(assemblyId, partId);
      return get(assemblyId);
    },
    async beforeTurn(session: Session, fresh: boolean): Promise<string | null> {
      const taskId = session.taskId;
      if (!taskId || !store.part(taskId)) return null;
      await running.get(taskId)?.done;
      const task = getTask(db, taskId);
      if (!task?.parentTaskId) return null;
      const assembly = store.assembly(task.parentTaskId);
      const part = store.part(taskId);
      if (!part) return null;
      const lines = [...part.nextPromptLines];
      store.savePart(taskId, { nextPromptLines: [] });
      if (!fresh && part.contractSeenAt !== assembly.contractUpdatedAt) {
        lines.push(text.contractChangedText(assembly.contract));
        store.savePart(taskId, { contractSeenAt: assembly.contractUpdatedAt });
      }
      if (
        !assembly.paused &&
        !part.excluded &&
        task.worktreePath &&
        part.lastSyncedTip !== assembly.verifiedTip
      ) {
        const branch = await git.currentBranch(task.worktreePath);
        const operation = await git.operationInProgress(task.worktreePath);
        if (branch !== task.branch) lines.push(text.driftText(branch, task.branch ?? ""));
        else if (operation)
          lines.push(`Integrated work is waiting: finish ${operation} before syncing.`);
        else if ((await dirtyFiles(task)).length > 0)
          lines.push(text.waitingWorkText(get(task.parentTaskId).integrationBranch));
        else {
          const recent = landedSince(task.parentTaskId, part.lastSyncedTip);
          const result = await sync(task, assembly.verifiedTip);
          if (result.outcome === "clean") lines.push(text.syncedText(recent));
          else if (result.outcome === "conflict")
            lines.push(
              text.conflictText(result.files, get(task.parentTaskId).integrationBranch, recent),
            );
          else lines.push(`Integrated work could not be synced: ${result.reason}`);
        }
      }
      announce(task.parentTaskId);
      return lines.length > 0 ? lines.join("\n\n") : null;
    },
    preambleContext(taskId: string): string | null {
      const task = getTask(db, taskId);
      if (!task?.parentTaskId || !store.part(taskId)) return null;
      const assembly = store.assembly(task.parentTaskId);
      store.savePart(taskId, { contractSeenAt: assembly.contractUpdatedAt });
      return text.contractSection(assembly.contract);
    },
    async recover(): Promise<void> {
      for (const assembly of listAssemblyRecords(db)) {
        try {
          const view = get(assembly.taskId);
          for (const part of listPartRecords(db, assembly.taskId)) {
            const task = getTask(db, part.taskId);
            if (
              part.merging &&
              task?.worktreePath &&
              (await git.mergingCommit(task.worktreePath)) === part.merging
            )
              await git.abortMerge(task.worktreePath);
            store.savePart(part.taskId, { merging: null });
          }
          const branch = await resolveCommit(view.folder, `refs/heads/${view.integrationBranch}`);
          for (const landing of store.open(assembly.taskId)) {
            if (landing.status !== "running") continue;
            const parent = branch ? await resolveCommit(view.folder, `${branch}^1`) : null;
            if (
              branch &&
              branch !== assembly.verifiedTip &&
              parent === assembly.verifiedTip &&
              branch === landing.tipAfter &&
              landing.partHead
            ) {
              transaction(db, () => {
                store.saveAssembly(assembly.taskId, {
                  verifiedTip: branch,
                  tipCheck: {
                    status: assembly.checksMode === "none" ? "none" : "passed",
                    sha: branch,
                    summary: null,
                    at: Date.now(),
                  },
                });
                if (landing.partId)
                  store.savePart(landing.partId, {
                    landedSha: landing.partHead,
                    pendingCommits: 0,
                    attempts: 0,
                  });
                store.saveLanding(landing.id, { status: "landed", endedAt: Date.now() });
              });
            } else {
              log(landing.id, {
                status: "interrupted",
                detail: "Integration was interrupted; queued again.",
                endedAt: Date.now(),
              });
              const task = landing.partId ? getTask(db, landing.partId) : null;
              if (task) store.enqueue(assembly.taskId, task);
            }
          }
          const saved = store.assembly(assembly.taskId);
          if (branch !== saved.verifiedTip) {
            hold(assembly.taskId, text.CAS_TEXT);
            continue;
          }
          await git.detachAt(view.folder, saved.verifiedTip);
          await git.updateSubmodules(view.folder);
          announce(assembly.taskId);
          kick(assembly.taskId);
        } catch (error) {
          hold(assembly.taskId, `Integration recovery failed: ${messageOf(error)}`);
        }
      }
    },
    async idle(): Promise<void> {
      while (workers.size > 0 || pending.size > 0)
        await Promise.all([...workers.values(), ...pending]);
    },
    async dispose(): Promise<void> {
      disposed = true;
      off();
      for (const controller of commands) controller.abort();
      await Promise.all([...workers.values(), ...pending]);
    },
  };
}

export type AssemblyService = ReturnType<typeof createAssemblyService>;
