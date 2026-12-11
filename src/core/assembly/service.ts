import { join } from "node:path";
import { dependencyCycle } from "@shared/assembly";
import type { ProjectSettings } from "@shared/config";
import type {
  Assembly,
  AssemblyPartPatch,
  AssemblyPatch,
  DroppedLines,
  FinishAssembly,
  FinishPreview,
  Landing,
  NewAssembly,
  Project,
  Session,
  Task,
} from "@shared/contracts";
import {
  ASSEMBLY_PULL_REQUEST_BODY_MAX,
  CHECK_OUTPUT_TAIL_BYTES,
  LANDING_ATTEMPTS,
} from "@shared/limits";
import { overlapMetric } from "../advisor/metrics";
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
  listTasks,
} from "../db/rows";
import type { EngineRegistry } from "../engines/types";
import { HttpError } from "../http/server";
import { isInside, isSameOrInside } from "../platform/paths";
import { runShellCommand, type ShellResult } from "../platform/shell";
import type { Rooms } from "../rooms/rooms";
import type { AssemblyHooks, TaskRuntime } from "../tasks/types";
import {
  gitOk,
  headOf,
  repoOf,
  resolveCommit,
  uncommittedFiles,
  withoutRepoVariables,
} from "../workspaces/git";
import { createAssembly } from "./create";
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
  engines: Pick<EngineRegistry, "get">;
  settingsFor?: (project: Project) => ProjectSettings;
  /** The git stream supplies this when it is available; no token or CLI lookup here. */
  openPullRequest?: (taskId: string, draft: { title: string; body: string }) => Promise<Task>;
}

const refusal = (message: string) => new HttpError(409, message);
const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

export function createAssemblyService(deps: AssemblyDeps) {
  const { db, bus, tasks, rooms } = deps;
  const store = assemblyStore(db);
  const settingsFor = deps.settingsFor ?? defaultSettings;
  const noHooks = join(deps.dataDir, "assembly-no-hooks");
  const workers = new Map<string, Promise<void>>();
  const running = new Map<string, Promise<void>>();
  const controls = new Map<string, Promise<void>>();
  const finishing = new Set<string>();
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
    const assembly = get(id);
    const task = card(id);
    if (task.archivedAt === null && task.status !== "done" && task.attention === null) {
      const ready =
        assembly.parts.length > 0 &&
        assembly.parts.every(
          (p) =>
            p.excluded ||
            (p.landedSha !== null &&
              p.pendingCommits === 0 &&
              !["landing", "queued", "working"].includes(p.state)),
        );
      const active = assembly.parts.some((p) => ["working", "landing", "queued"].includes(p.state));
      tasks.setByAssembly(id, {
        status: ready ? "review" : active ? "working" : "todo",
        activity: null,
      });
    }
    bus.emit("assembly.updated", { assembly });
  }

  async function exclusive<T>(id: string, operation: () => Promise<T>): Promise<T> {
    const before = controls.get(id) ?? Promise.resolve();
    const held = Promise.withResolvers<void>();
    const tail = before.then(() => held.promise);
    controls.set(id, tail);
    await before;
    try {
      await workers.get(id);
      return await operation();
    } finally {
      held.resolve();
      if (controls.get(id) === tail) {
        controls.delete(id);
        kick(id);
      }
    }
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
    const outputs =
      task.kind === "assembly"
        ? store.workspace(task.id).checkOutputs
        : (store.part(task.id)?.checkOutputs ?? []);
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
      const added = (await git.untrackedEntries(root)).filter(
        (path) => !git.coveredBy(path, before),
      );
      const part = store.part(task.id);
      if (task.kind === "assembly") {
        const workspace = store.workspace(task.id);
        store.saveWorkspace(task.id, {
          ...workspace,
          checkOutputs: [...new Set([...workspace.checkOutputs, ...added])],
        });
      } else if (part) {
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
    if (disposed) controller.abort();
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
      const once = () => aroundPartCheck(task, cwd, run);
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
    const tracked = (await gitOk(root, ["ls-tree", "-r", "--name-only", "-z", "HEAD"]))
      .split("\0")
      .filter(Boolean);
    if (tracked.some((path) => git.coveredBy(path, store.part(task.id)?.checkOutputs ?? [])))
      return "This commit includes check outputs. Remove them from the commit before landing.";
    const copies = await copiedPaths(task);
    if (tracked.some((path) => git.coveredBy(path, copies)))
      return "This commit includes copied files. Remove them from the commit before landing.";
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
    if (disposed) throw refusal("Integration stopped before advancing. Queued for restart.");
    const assembly = get(landing.assemblyId);
    const next = await git.landingCommit(
      assembly.folder,
      await git.treeOf(assembly.folder, head),
      [assembly.verifiedTip, head],
      landing.kind === "part" ? `Land ${landing.partTitle}` : `Update from ${assembly.baseBranch}`,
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
        noHooks,
      ))
    )
      throw refusal(text.CAS_TEXT);
    recordAdvanced(landing, head, next);
    await finalizeLanding(store.landing(landing.id));
  }

  function recordAdvanced(landing: Landing, head: string, next: string): void {
    transaction(db, () => {
      store.saveAssembly(landing.assemblyId, {
        verifiedTip: next,
        tipCheck: {
          status: store.progress(landing.id).checkStatus ?? "none",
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
      const baseSha = store.progress(landing.id).baseSha;
      if (baseSha) tasks.setByAssembly(landing.assemblyId, { baseSha });
      store.saveLanding(landing.id, { status: "landed", endedAt: Date.now() });
    });
  }

  async function finalizeLanding(landing: Landing): Promise<void> {
    if (store.progress(landing.id).finalizedAt !== null) return;
    const assembly = get(landing.assemblyId);
    await git.detachAt(assembly.folder, assembly.verifiedTip, noHooks);
    await git.updateSubmodules(assembly.folder);
    if (landing.kind === "part" && git.touchesManifest(landing.files))
      await setupIntegration(card(assembly.taskId));
    transaction(db, () => {
      post(
        assembly.taskId,
        text.landedPost(landing.kind === "base" ? "Base update" : landing.partTitle, landing.files),
      );
      store.saveProgress(landing.id, { ...store.progress(landing.id), finalizedAt: Date.now() });
    });
    log(landing.id, {});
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
    const controller = new AbortController();
    if (disposed) controller.abort();
    commands.add(controller);
    try {
      const outcome = await tasks.setUpWorkspace(task.id, controller.signal, { force: true });
      if (outcome.status === "failed") throw refusal(outcome.report);
      if (outcome.status === "stopped")
        throw refusal("Integration setup was stopped. Retry after it has finished.");
    } finally {
      commands.delete(controller);
    }
  }

  async function initialize(assemblyId: string): Promise<Assembly> {
    const task = card(assemblyId);
    const assembly = get(assemblyId);
    try {
      await tasks.ensureWorkspace(assemblyId);
      await git.detachAt(assembly.folder, assembly.verifiedTip, noHooks);
      await git.updateSubmodules(assembly.folder);
      await setupIntegration(task);
      const outcome = await check(card(assemblyId), false);
      if (
        (await headOf(assembly.folder)) !== assembly.verifiedTip ||
        (await dirtyFiles(card(assemblyId))).length > 0
      )
        throw refusal(
          "The setup or check changed the base's files. Save those changes before starting parts.",
        );
      store.saveAssembly(assemblyId, {
        tipCheck: {
          status: outcome ? (outcome.exitCode === 0 ? "passed" : "failed") : "none",
          sha: assembly.verifiedTip,
          summary:
            outcome && outcome.exitCode !== 0
              ? text.checkFailureText(outcome.outputTail, [])
              : null,
          at: Date.now(),
        },
      });
      if (outcome && outcome.exitCode !== 0)
        hold(assemblyId, text.baseFailsText(assembly.baseBranch));
      else tasks.setByAssembly(assemblyId, { attention: null });
    } catch (error) {
      const detail = `The integration folder could not be prepared: ${messageOf(error)} Fix the problem and update from base before starting parts.`;
      store.saveAssembly(assemblyId, {
        tipCheck: { status: "failed", sha: assembly.verifiedTip, summary: detail, at: Date.now() },
      });
      hold(assemblyId, detail);
    }
    await startDependents(assemblyId);
    announce(assemblyId);
    return get(assemblyId);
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
    store.saveProgress(landing.id, {
      checkStatus: result ? "passed" : "none",
      finalizedAt: null,
      baseSha: null,
    });
    await advance(
      landing,
      merged.head,
      await git.filesBetween(assembly.folder, assembly.verifiedTip, merged.head),
    );
    return null;
  }

  async function runBase(queued: Landing): Promise<void> {
    const task = card(queued.assemblyId);
    const assembly = get(task.id);
    const landing = log(queued.id, {
      status: "running",
      startedAt: Date.now(),
      tipBefore: assembly.verifiedTip,
    });
    const root = assembly.folder;
    const operation = await git.operationInProgress(root);
    if (operation) throw refusal(`Finish ${operation} in the integration folder first.`);
    if ((await dirtyFiles(task)).length > 0)
      throw refusal(
        "The integration folder has uncommitted changes. Save them before updating from base.",
      );
    if ((await git.currentBranch(root)) !== null)
      throw refusal(
        "The integration folder is no longer detached. Restore it before updating from base.",
      );
    if (
      (await resolveCommit(root, `refs/heads/${assembly.integrationBranch}`)) !==
      assembly.verifiedTip
    )
      throw refusal(text.CAS_TEXT);
    const base = await resolveCommit(root, `refs/heads/${assembly.baseBranch}`);
    if (!base) throw refusal("The local base branch no longer exists. Restore it first.");
    await git.detachAt(root, assembly.verifiedTip, noHooks);
    store.saveWorkspace(task.id, { ...store.workspace(task.id), merging: base });
    try {
      const merged = await git.mergeInto(root, base, `Update from ${assembly.baseBranch}`, noHooks);
      store.saveWorkspace(task.id, { ...store.workspace(task.id), merging: null });
      if (merged.outcome === "conflict") {
        const detail = `Updating from ${assembly.baseBranch} conflicts in ${merged.files.join(", ")}. Resolve the base changes before trying again.`;
        log(landing.id, {
          status: "conflict",
          conflictFiles: merged.files,
          detail,
          endedAt: Date.now(),
        });
        hold(task.id, detail);
        return;
      }
      if (merged.outcome === "refused") throw refusal(merged.reason);
      await git.updateSubmodules(root);
      const files = await git.filesBetween(root, assembly.verifiedTip, merged.head);
      if (git.touchesManifest(files) || assembly.tipCheck.status === "failed")
        await setupIntegration(task);
      const outcome = await check(task, true);
      if (outcome && outcome.exitCode !== 0) {
        const detail = `The checks failed after updating from ${assembly.baseBranch}. The integration branch did not move. Fix the base and try again.`;
        log(landing.id, {
          status: "checks_failed",
          checkTail: outcome.outputTail,
          detail,
          endedAt: Date.now(),
        });
        hold(task.id, detail);
        return;
      }
      if ((await headOf(root)) !== merged.head || (await dirtyFiles(task)).length > 0)
        throw refusal(
          "The setup or check changed tracked files. Save those changes before updating from base.",
        );
      store.saveProgress(landing.id, {
        checkStatus: outcome ? "passed" : "none",
        finalizedAt: null,
        baseSha: base,
      });
      if (merged.head === assembly.verifiedTip) {
        store.saveAssembly(task.id, {
          tipCheck: {
            status: outcome ? "passed" : "none",
            sha: assembly.verifiedTip,
            summary: null,
            at: Date.now(),
          },
        });
        log(landing.id, {
          status: "skipped",
          detail: "The verified tip already includes the base.",
          endedAt: Date.now(),
        });
      } else await advance(landing, merged.head, files);
      tasks.setByAssembly(task.id, { attention: null });
    } finally {
      const ownMerge = store.workspace(task.id).merging;
      if (ownMerge && (await git.mergingCommit(root)) === ownMerge) await git.abortMerge(root);
      store.saveWorkspace(task.id, { ...store.workspace(task.id), merging: null });
      await git.detachAt(root, store.assembly(task.id).verifiedTip, noHooks);
      await git.updateSubmodules(root);
      announce(task.id);
    }
  }

  function kick(assemblyId: string): void {
    if (disposed || workers.has(assemblyId) || stopping.has(assemblyId) || controls.has(assemblyId))
      return;
    // Reserve the assembly before yielding; there is exactly one consumer of its SQL queue.
    const work = Promise.resolve()
      .then(async () => {
        for (;;) {
          if (
            disposed ||
            stopping.has(assemblyId) ||
            controls.has(assemblyId) ||
            !getAssemblyRecord(db, assemblyId)
          )
            return;
          if (get(assemblyId).paused || card(assemblyId).archivedAt !== null) return;
          const next = store.open(assemblyId).find((l) => l.status === "queued");
          if (!next) return;
          if (next.kind === "base") {
            try {
              await runBase(next);
              await startDependents(assemblyId);
            } catch (error) {
              if (disposed && store.landing(next.id).status !== "landed") {
                log(next.id, {
                  status: "interrupted",
                  detail: "Integration stopped; queued for restart.",
                  endedAt: Date.now(),
                });
                store.enqueue(assemblyId, null);
              } else if (store.landing(next.id).status !== "landed")
                log(next.id, { status: "refused", detail: messageOf(error), endedAt: Date.now() });
              if (!disposed) hold(assemblyId, `Base update failed: ${messageOf(error)}`);
            }
            continue;
          }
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
          running.set(task.id, held.promise);
          let followup: string | null = null;
          try {
            followup = await runPart(next);
          } catch (error) {
            if (disposed && store.landing(next.id).status !== "landed") {
              log(next.id, {
                status: "interrupted",
                detail: "Integration stopped; queued for restart.",
                endedAt: Date.now(),
              });
              store.enqueue(assemblyId, task);
            } else if (store.landing(next.id).status === "landed") {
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
    if (stopping.has(assemblyId) || disposed || card(assemblyId).archivedAt !== null) return;
    const assembly = get(assemblyId);
    if (["failed", "running"].includes(assembly.tipCheck.status)) return;
    const workspace = store.workspace(assemblyId);
    if (workspace.startRequested)
      store.saveWorkspace(assemblyId, { ...workspace, startRequested: false });
    for (const part of get(assemblyId).parts) {
      const task = getTask(db, part.taskId);
      if (
        !task ||
        task.archivedAt !== null ||
        task.status !== "todo" ||
        part.excluded ||
        (part.dependsOn.length === 0 && !workspace.startRequested) ||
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

  async function doneProblem(assemblyId: string): Promise<string | null> {
    if (store.open(assemblyId).length > 0 || store.unfinished(assemblyId).length > 0)
      return "Wait for the queued landings before finishing.";
    for (const part of get(assemblyId).parts) {
      if (part.excluded) continue;
      const task = partTask(assemblyId, part.taskId);
      if (tasks.isActive(task.id)) return "Stop every part before finishing the assembly.";
      if (!part.landedSha || (await refreshPart(task)) > 0 || (await dirtyFiles(task)).length > 0)
        return "Land or exclude every part before finishing the assembly.";
      if (task.worktreePath && !(await git.isAncestor(task.worktreePath, part.landedSha, "HEAD")))
        return text.REWRITTEN_TEXT;
    }
    return null;
  }

  async function finishPreview(assemblyId: string): Promise<FinishPreview> {
    const assembly = get(assemblyId);
    const task = card(assemblyId);
    const project = projectOf(task);
    const repo = await repoOf(project.path);
    if (!repo) throw refusal("The project is no longer a git repository.");
    const base = await resolveCommit(repo.root, `refs/heads/${assembly.baseBranch}`);
    const commits = base
      ? Number(
          (
            await gitOk(repo.root, ["rev-list", "--count", `${base}..${assembly.verifiedTip}`])
          ).trim(),
        )
      : 0;
    let blocked =
      task.archivedAt !== null ? "The assembly is archived." : await doneProblem(assemblyId);
    const allPartsProblem = blocked;
    if (
      !blocked &&
      (await resolveCommit(repo.root, `refs/heads/${assembly.integrationBranch}`)) !==
        assembly.verifiedTip
    )
      blocked = text.CAS_TEXT;
    if (!blocked && (!base || !(await git.isAncestor(repo.root, base, assembly.verifiedTip))))
      blocked = "Update from base first.";
    if (!blocked && (await git.currentBranch(repo.root)) !== assembly.baseBranch)
      blocked = `The project checkout must be on the base branch \`${assembly.baseBranch}\`.`;
    if (!blocked && (await uncommittedFiles(repo.root)).length > 0)
      blocked = "The project checkout has uncommitted changes. Save them before merging.";
    if (!blocked && (await git.operationInProgress(repo.root)))
      blocked = "Finish the git operation in the project checkout before merging.";
    if (!blocked)
      for (const other of listTasks(db)) {
        if (other.isolation !== "none" || !tasks.isActive(other.id)) continue;
        const folder = projectOf(other).path;
        if (isSameOrInside(folder, repo.root) || isInside(repo.root, folder)) {
          blocked = `Stop "${other.title}", which is working without isolation in this checkout, before merging.`;
          break;
        }
      }
    const logLines = store
      .landedSince(assemblyId, null)
      .map((l) => `- ${l.kind === "base" ? "Base update" : l.partTitle}: ${l.files.join(", ")}`);
    return {
      commits,
      merge: { blocked },
      pullRequest: {
        blocked:
          allPartsProblem ??
          (deps.openPullRequest ? null : "Pull requests come with the git stream"),
        title: task.title,
        body: [assembly.contract, "Landed work", ...logLines]
          .join("\n\n")
          .slice(0, ASSEMBLY_PULL_REQUEST_BODY_MAX),
      },
    };
  }

  function requireOpen(id: string): void {
    if (disposed || stopping.has(id) || card(id).archivedAt !== null)
      throw refusal("The assembly is archived or is being removed.");
  }

  async function updatePart(
    assemblyId: string,
    partId: string,
    patch: AssemblyPartPatch,
  ): Promise<Assembly> {
    requireOpen(assemblyId);
    partTask(assemblyId, partId);
    const parts = listPartRecords(db, assemblyId);
    const current = store.part(partId);
    const allowed = new Set([...parts.map((p) => p.taskId), ...(current?.dependsOn ?? [])]);
    if (patch.dependsOn.some((id) => id === partId || !allowed.has(id)))
      throw new HttpError(400, "Dependencies must name other parts of this assembly.");
    const cycle = dependencyCycle(
      parts.map((p) => ({
        id: p.taskId,
        dependsOn: p.taskId === partId ? patch.dependsOn : p.dependsOn,
      })),
    );
    if (cycle) throw new HttpError(400, `These parts wait for each other: ${cycle.join(" → ")}`);
    store.savePart(partId, { dependsOn: [...new Set(patch.dependsOn)] });
    announce(assemblyId);
    return get(assemblyId);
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
    const ids = new Set(candidates.map((task) => task.id));
    const metric = await overlapMetric(db, card(assemblyId).projectId);
    if (!getAssemblyRecord(db, assemblyId)) return;
    for (const { a, b, files } of metric.pairs) {
      if (
        !ids.has(a.taskId) ||
        !ids.has(b.taskId) ||
        !store.part(a.taskId) ||
        !store.part(b.taskId)
      )
        continue;
      const [first, second] = [a.taskId, b.taskId].sort();
      for (const path of files) {
        const added = db
          .query(
            "INSERT OR IGNORE INTO assembly_overlaps (assembly_id,part_a,part_b,path,created_at) VALUES (?1,?2,?3,?4,?5)",
          )
          .run(assemblyId, first ?? "", second ?? "", path, Date.now());
        if (added.changes === 0) continue;
        for (const task of [a, b]) {
          const part = store.part(task.taskId);
          if (part)
            store.savePart(task.taskId, {
              nextPromptLines: [...part.nextPromptLines, text.overlapText(a.title, b.title, path)],
            });
        }
      }
    }
    announce(assemblyId);
  }

  const offTurn = bus.on("turn.updated", ({ turn }) => {
    if (turn.status === "running") return;
    const session = getSession(db, turn.sessionId);
    const task = session?.taskId ? getTask(db, session.taskId) : null;
    if (task?.parentTaskId && store.part(task.id))
      background(overlap(task.parentTaskId, task.id), task.id);
  });
  const offTask = bus.on("task.updated", ({ task }) => {
    if (task.parentTaskId && store.part(task.id)) announce(task.parentTaskId);
  });
  const offRemoved = bus.on("task.removed", ({ taskId }) => {
    for (const assembly of listAssemblyRecords(db)) {
      if (assembly.removedParts[taskId] !== undefined) announce(assembly.taskId);
    }
  });

  const hooks: AssemblyHooks = {
    isPart: (task) =>
      task.parentTaskId !== null && getTask(db, task.parentTaskId)?.kind === "assembly",
    beforeWrite(task) {
      if (task.isolation !== "none") return;
      const path = projectOf(task).path;
      if ([...finishing].some((folder) => isSameOrInside(path, folder) || isInside(folder, path)))
        throw refusal("The integration is being merged into this checkout. Wait for it to finish.");
    },
    partStarting(task) {
      if (stopping.has(task.id) || stopping.has(task.parentTaskId ?? ""))
        throw refusal("The part is being removed or archived.");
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
    async beforeDone(task) {
      const part = store.part(task.id);
      if (
        part &&
        !part.excluded &&
        ((await refreshPart(task)) > 0 ||
          (await dirtyFiles(task)).length > 0 ||
          store.open(task.parentTaskId ?? "").some((l) => l.partId === task.id))
      )
        throw refusal("This part has work that has not landed. Land now or exclude it.");
      if (task.kind === "assembly") {
        const problem = await doneProblem(task.id);
        if (problem) throw refusal(problem);
      }
    },
    async settle(taskId) {
      const task = getTask(db, taskId);
      if (task?.parentTaskId && store.part(taskId)) {
        const record = store.assembly(task.parentTaskId);
        store.saveAssembly(task.parentTaskId, {
          removedParts: { ...record.removedParts, [taskId]: task.title },
        });
      }
      stopping.add(taskId);
      await running.get(taskId);
      await controls.get(task?.parentTaskId ?? taskId);
      await workers.get(taskId);
      return () => {
        stopping.delete(taskId);
        if (task?.parentTaskId) kick(task.parentTaskId);
        else if (task?.kind === "assembly") kick(taskId);
      };
    },
  };

  return {
    ...hooks,
    get,
    create: (input: NewAssembly) =>
      createAssembly(input, deps, (id) => exclusive(id, () => initialize(id))),
    finishPreview,
    updatePart,
    async update(assemblyId: string, patch: AssemblyPatch): Promise<Assembly> {
      requireOpen(assemblyId);
      const current = store.assembly(assemblyId);
      if (patch.contract !== undefined)
        store.saveAssembly(assemblyId, {
          contract: patch.contract,
          contractUpdatedAt: Math.max(Date.now(), current.contractUpdatedAt + 1),
        });
      if (patch.paused !== undefined) store.saveAssembly(assemblyId, { paused: patch.paused });
      if (patch.checksMode !== undefined && patch.checksMode !== current.checksMode) {
        await exclusive(assemblyId, async () => {
          const saved = store.assembly(assemblyId);
          store.saveAssembly(assemblyId, {
            checksMode: patch.checksMode,
            tipCheck: {
              ...saved.tipCheck,
              status: patch.checksMode === "none" ? "none" : "running",
            },
          });
          if (patch.checksMode === "combined") store.enqueue(assemblyId, null);
          else tasks.setByAssembly(assemblyId, { attention: null });
        });
      }
      announce(assemblyId);
      await startDependents(assemblyId);
      kick(assemblyId);
      return get(assemblyId);
    },
    async exclude(assemblyId: string, partId: string): Promise<Assembly> {
      requireOpen(assemblyId);
      partTask(assemblyId, partId);
      return exclusive(assemblyId, async () => {
        store.savePart(partId, { excluded: true });
        for (const landing of store.open(assemblyId).filter((l) => l.partId === partId))
          log(landing.id, {
            status: "skipped",
            detail: "The part was excluded; its landed work stays.",
            endedAt: Date.now(),
          });
        announce(assemblyId);
        return get(assemblyId);
      });
    },
    async startAnyway(assemblyId: string, partId: string): Promise<Assembly> {
      const part = get(assemblyId).parts.find((p) => p.taskId === partId);
      if (!part || part.removedDependencies.length === 0)
        throw refusal("This part has no removed dependency.");
      await updatePart(assemblyId, partId, {
        dependsOn: part.dependsOn.filter(
          (id) => !part.removedDependencies.some((d) => d.taskId === id),
        ),
      });
      await tasks.begin(partId).done;
      return get(assemblyId);
    },
    async approve(assemblyId: string, partId: string): Promise<Assembly> {
      requireOpen(assemblyId);
      await exclusive(assemblyId, async () => {
        const task = partTask(assemblyId, partId);
        if (tasks.isActive(partId))
          throw refusal("Wait for the part's turn before approving its resolution.");
        const last = get(assemblyId).parts.find((p) => p.taskId === partId)?.lastLanding;
        if (
          last?.status !== "held_resolution" ||
          !task.worktreePath ||
          (await headOf(task.worktreePath)) !== last.partHead
        )
          throw refusal("The held resolution changed. Land it again before approving.");
        const guard = await resolution(task, store.assembly(assemblyId).verifiedTip);
        const part = store.part(partId);
        if (!part) throw new HttpError(404, "No such part.");
        store.savePart(partId, {
          approvedMerges: [...new Set([...part.approvedMerges, ...guard.merges])],
        });
        tasks.setByAssembly(partId, { status: "review", attention: null });
      });
      await queuePart(assemblyId, partId);
      return get(assemblyId);
    },
    async reland(assemblyId: string, partId: string): Promise<Assembly> {
      requireOpen(assemblyId);
      await exclusive(assemblyId, async () => {
        const task = partTask(assemblyId, partId);
        if (tasks.isActive(partId)) throw refusal("Wait for the part's turn before re-landing.");
        store.savePart(partId, { landedSha: null, attempts: 0, approvedMerges: [] });
        tasks.setByAssembly(task.id, { status: "review", attention: null });
      });
      await queuePart(assemblyId, partId);
      return get(assemblyId);
    },
    async adoptBranch(assemblyId: string, partId: string): Promise<Assembly> {
      requireOpen(assemblyId);
      return exclusive(assemblyId, async () => {
        const task = partTask(assemblyId, partId);
        if (!task.worktreePath || tasks.isActive(partId))
          throw refusal("Wait for the part's turn before adopting its branch.");
        const branch = await git.currentBranch(task.worktreePath);
        if (!branch)
          throw refusal("A detached HEAD cannot be adopted. Switch to a local branch first.");
        if (
          branch === get(assemblyId).baseBranch ||
          listTasks(db, { includeArchived: true }).some(
            (t) => t.id !== partId && t.branch === branch && t.projectId === task.projectId,
          )
        )
          throw refusal("That branch belongs to the base or another task. Choose another branch.");
        tasks.setByAssembly(partId, { branch, attention: null, status: "review" });
        announce(assemblyId);
        return get(assemblyId);
      });
    },
    async updateBase(assemblyId: string): Promise<Assembly> {
      requireOpen(assemblyId);
      if (!store.open(assemblyId).some((l) => l.kind === "base")) {
        const landing = store.enqueue(assemblyId, null);
        bus.emit("landing.updated", { landing });
      }
      announce(assemblyId);
      kick(assemblyId);
      return get(assemblyId);
    },
    async finish(assemblyId: string, input: FinishAssembly): Promise<Assembly | Task> {
      requireOpen(assemblyId);
      return exclusive(assemblyId, async () => {
        const project = projectOf(card(assemblyId));
        const repo = await repoOf(project.path);
        if (!repo) throw refusal("The project is no longer a git repository.");
        if (finishing.has(repo.root))
          throw refusal("An integration is already being merged into this checkout.");
        finishing.add(repo.root);
        try {
          const preview = await finishPreview(assemblyId);
          if (input.way === "pull_request") {
            if (preview.pullRequest.blocked) throw refusal(preview.pullRequest.blocked);
            if (!deps.openPullRequest) throw refusal("Pull requests come with the git stream");
            return await deps.openPullRequest(assemblyId, {
              title: input.title ?? preview.pullRequest.title,
              body: input.body ?? preview.pullRequest.body,
            });
          }
          if (preview.merge.blocked) throw refusal(preview.merge.blocked);
          const assembly = get(assemblyId);
          await gitOk(repo.root, [
            ...git.ownCommitConfig(noHooks),
            "merge",
            "--ff-only",
            "--no-verify",
            "--no-gpg-sign",
            assembly.verifiedTip,
          ]);
          tasks.setByAssembly(assemblyId, { status: "done", attention: null, activity: null });
          announce(assemblyId);
          return get(assemblyId);
        } finally {
          finishing.delete(repo.root);
        }
      });
    },
    async land(assemblyId: string, partId: string): Promise<Assembly> {
      await queuePart(assemblyId, partId);
      return get(assemblyId);
    },
    async beforeTurn(session: Session, fresh: boolean): Promise<string | null> {
      const taskId = session.taskId;
      if (!taskId || !store.part(taskId)) return null;
      while (running.has(taskId)) await running.get(taskId);
      if (disposed || stopping.has(taskId)) return null;
      const held = Promise.withResolvers<void>();
      running.set(taskId, held.promise);
      try {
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
      } finally {
        running.delete(taskId);
        held.resolve();
      }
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
          await tasks.ensureWorkspace(assembly.taskId);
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
          const workspace = store.workspace(assembly.taskId);
          if (workspace.merging && (await git.mergingCommit(view.folder)) === workspace.merging)
            await git.abortMerge(view.folder);
          store.saveWorkspace(assembly.taskId, { ...workspace, merging: null });
          const branch = await resolveCommit(view.folder, `refs/heads/${view.integrationBranch}`);
          for (const landing of store.open(assembly.taskId)) {
            if (landing.status !== "running") continue;
            const saved = store.assembly(assembly.taskId);
            const parent = branch ? await resolveCommit(view.folder, `${branch}^1`) : null;
            const progress = store.progress(landing.id);
            if (
              branch &&
              branch !== saved.verifiedTip &&
              parent === saved.verifiedTip &&
              branch === landing.tipAfter &&
              landing.partHead &&
              progress.checkStatus !== null
            ) {
              recordAdvanced(landing, landing.partHead, branch);
            } else {
              log(landing.id, {
                status: "interrupted",
                detail: "Integration was interrupted; queued again.",
                endedAt: Date.now(),
              });
              const task = landing.partId ? getTask(db, landing.partId) : null;
              if (landing.kind === "base" || task) {
                const queued = store.enqueue(assembly.taskId, task);
                bus.emit("landing.updated", { landing: queued });
              }
            }
          }
          const saved = store.assembly(assembly.taskId);
          if (branch !== saved.verifiedTip) {
            hold(assembly.taskId, text.CAS_TEXT);
            continue;
          }
          const operation = await git.operationInProgress(view.folder);
          if (operation)
            throw refusal(
              `Finish ${operation} in the integration folder before recovery can continue.`,
            );
          await git.detachAt(view.folder, saved.verifiedTip, noHooks);
          await git.updateSubmodules(view.folder);
          for (const landing of store.unfinished(assembly.taskId)) await finalizeLanding(landing);
          if (saved.tipCheck.status === "running" && store.open(assembly.taskId).length === 0)
            await initialize(assembly.taskId);
          await startDependents(assembly.taskId);
          announce(assembly.taskId);
          kick(assembly.taskId);
        } catch (error) {
          hold(assembly.taskId, `Integration recovery failed: ${messageOf(error)}`);
        }
      }
    },
    async idle(): Promise<void> {
      while (workers.size > 0 || pending.size > 0 || running.size > 0 || controls.size > 0)
        await Promise.all([
          ...workers.values(),
          ...pending,
          ...running.values(),
          ...controls.values(),
        ]);
    },
    async dispose(): Promise<void> {
      disposed = true;
      offTurn();
      offTask();
      offRemoved();
      for (const controller of commands) controller.abort();
      await Promise.all([
        ...workers.values(),
        ...pending,
        ...running.values(),
        ...controls.values(),
      ]);
    },
  };
}

export type AssemblyService = ReturnType<typeof createAssemblyService>;
