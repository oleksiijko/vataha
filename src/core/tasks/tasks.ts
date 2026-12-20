import { isSafeBranchName, type LaunchExtras, launchExtrasSchema } from "@shared/config";
import { nameIdentity } from "@shared/names";
import {
  AUTO_RESUME_MAX,
  DEFAULT_PROVIDER_RESUME,
  type ProviderLimit,
  providerLimit,
  providerResumeSettingsSchema,
} from "@shared/provider-limit";
import { deriveTitle } from "@shared/task-display";
// The task service (docs/ARCHITECTURE.md, sections 4, 6 and 7): task lifecycle, workspaces,
// the setup command, the check gate, and the one place task status is derived.

import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { skillEngine } from "@shared/agent-skills";
import type { ProjectSettings } from "@shared/config";
import { rulesCannotStop } from "@shared/config-display";
import type {
  Agent,
  Attention,
  BlockAccess,
  Changes,
  Item,
  Project,
  Room,
  Session,
  Task,
  TaskEvent,
  TaskStatus,
  Turn,
  UnsavedWork,
} from "@shared/contracts";
import {
  agentSchema,
  importedChatSchema,
  MAX_LINKED_PROJECTS,
  refreshTaskLaunchSchema,
} from "@shared/contracts";
import { newId } from "@shared/ids";
import { issueAddress, issueImportSchema, issueSnapshot, quoteIssue } from "@shared/issue";
import { composeLaunchPrompt } from "@shared/launch-prompt";
import * as L from "@shared/limits";
import type { Bus } from "../bus";
import { ALREADY_IN_WORKTREE, copyMatchingFiles } from "../config/copy-files";
import { defaultSettings } from "../config/project-file";
import { type Db, transaction } from "../db/db";
import { requireRevision } from "../db/revision";
import {
  getAgent,
  getAssemblyRecord,
  getProject,
  getProjectRevision,
  getRoom,
  getRoomWithMembers,
  getSession,
  getSetting,
  getTask,
  getTaskSession,
  type ItemRow,
  insertRow,
  itemFromRow,
  listAgents,
  listPendingRequests,
  listProjects,
  listRoomMembers,
  listTasks,
  listTurns,
  taskEventToRow,
  taskToRow,
} from "../db/rows";
import { failureSummary } from "../engines/engine-session";
import type { EngineRegistry } from "../engines/types";
import { originUrl } from "../git/branch";
import { cleanLine } from "../git/clean";
import { describeRemote } from "../git/remote";
import { HttpError } from "../http/server";
import { isInside, isSameOrInside, pathKey, realPath } from "../platform/paths";
import { runShellCommand, type ShellResult } from "../platform/shell";
import type { PromptInput, SessionManager } from "../sessions/types";
import {
  branchKeptBecause,
  commitsOnlyIn,
  committedChanges,
  commonGitDirectory,
  deleteOwnBranch,
  ensureWorktree,
  headOf,
  listWorktrees,
  mergeBase,
  reattachWorktree,
  removeWorktree,
  repoOf,
  resolveCommit,
  uncommittedFiles,
  verifyTaskWorktree,
  withoutRepoVariables,
  workspaceChanges,
} from "../workspaces/git";
import {
  branchName,
  CONTINUE_PROMPT,
  checkFixPrompt,
  commandNotice,
  crewPreamble,
  handoffReference,
  handoverNotice,
  handoverPrompt,
  oneLine,
} from "./text";
import type { AssemblyHooks, CreateTaskInput, SetupRun, TaskRuntime, WakeDigest } from "./types";

export interface TaskServiceDeps {
  db: Db;
  bus: Bus;
  sessions: SessionManager;
  /** Worktrees live in `<dataDir>/worktrees/<task id>`. */
  dataDir: string;
  /** Section 7's limits; tests shorten them. `checkTimeoutMs` wins over the project's limit. */
  setupTimeoutMs?: number;
  checkTimeoutMs?: number;
  /**
   * Section 19: a project's configuration (commands, copyFiles, branch template, default
   * agent, instructions, limits). Without it, the projects row and the default limits.
   */
  settingsFor?: (project: Project) => ProjectSettings;
  /** How long delete, archive and stop wait for start steps and checks to wind down. */
  haltWaitMs?: number;
  /** Engines as their driver in use sees them: one that cannot follow rules gets a notice. */
  engines?: Pick<EngineRegistry, "get">;
  launchExtras?: (agentId: string) => LaunchExtras;
}

/** What the service knows about a task beyond its row; lost on restart by design. */
interface Live {
  /** The start steps in flight (start, or continue of a task that never reached its agent). */
  run: AbortController | null;
  /** The running check command. */
  check: AbortController | null;
  /** A flow card's setup command, run for its flow outside the flow's queue. */
  setup: AbortController | null;
  /** Fix rounds sent since the last turn that was not a check turn. */
  checkRounds: number;
  /** Start steps and check runs still in flight; halting waits for them to finish. */
  work: Set<Promise<unknown>>;
  /** Pending permission and question requests, oldest first. */
  pending: Map<string, Attention>;
  toolTitles: Map<string, string>;
  /** The running turn, and the last one whose end was handled (events may repeat). */
  turnId: string | null;
  endedTurnId: string | null;
  /** High-rate engine activity is remembered without writing each delta. */
  activity: { at: number; writtenAt: number; timer: ReturnType<typeof setTimeout> | null } | null;
}

const conflict = (message: string) => new HttpError(409, message);
const notFound = (message: string) => new HttpError(404, message);
const badRequest = (message: string) => new HttpError(400, message);
const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));
const DETAIL_MAX = 300;

const questionAttention = (text: string): Attention => ({
  kind: "question",
  detail: oneLine(text, DETAIL_MAX) ?? "The agent has a question.",
});

type CheckResult = Extract<TaskEvent, { kind: "check" }>["data"];

interface WriteOptions {
  /** Emit `task.updated` even when the row did not change (a turn's usage changed the payload). */
  force?: boolean;
  /** A check gate result to record with the change. */
  check?: CheckResult;
}

const CHECKS_COULD_NOT_RUN =
  "Checks could not run: Open the task for details, fix the check command or folder, then retry.";

const FAILED_DETAIL: Partial<Record<NonNullable<Turn["stopReason"]>, string>> = {
  refusal: "The engine refused to continue.",
  max_tokens: "The engine hit its token limit.",
  max_turn_requests: "The engine hit its limit of requests for one turn.",
};

/**
 * A 502 the app shows as it is (it passes 502s through): what failed, the engine's reason on
 * one clean line, and what to do next.
 */
function agentFailed(what: string, error: unknown): HttpError {
  const reason = cleanLine(messageOf(error), DETAIL_MAX).replace(/[.!]+$/, "");
  return new HttpError(
    502,
    `${what}: ${reason}. Try again; if it keeps happening, the terminal running Vataha shows why.`,
  );
}

export function createTaskService(deps: TaskServiceDeps): TaskRuntime {
  const { db, bus, sessions } = deps;
  const setupTimeoutMs = deps.setupTimeoutMs ?? L.SETUP_COMMAND_TIMEOUT_MS;
  const settingsFor = deps.settingsFor ?? defaultSettings;
  const haltWaitMs = deps.haltWaitMs ?? L.HALT_WAIT_MS;
  /** Tasks a delete is working on: nothing may start or reach their agent meanwhile. */
  const removing = new Set<string>();
  const archiving = new Set<string>();
  const restoring = new Set<string>();
  const userSends = new Set<string>();
  const refuseIfLifecycleBusy = (taskId: string) => {
    if (removing.has(taskId)) throw conflict("The task is being deleted.");
    if (archiving.has(taskId)) throw conflict("The task is being archived.");
    if (restoring.has(taskId)) throw conflict("The task is being restored.");
  };
  const worktreesDir = join(realPath(deps.dataDir), "worktrees");
  const resumeTimers = new Map<string, ReturnType<typeof setTimeout>>();
  const lives = new Map<string, Live>();
  const sessionTasks = new Map<string, string | null>();
  const locks = new Map<string, Promise<void>>();
  let disposed = false;
  /** Section 22: set once by the assembly service. */
  let assembly: AssemblyHooks | null = null;
  const isPart = (task: Task) => assembly?.isPart(task) ?? false;
  /** False during the boot pass: waiting tasks start only once the core listens (`releaseSlots`). */
  let booted = false;

  // ─── Rows ──────────────────────────────────────────────────────────────────────────────

  const mustTask = (taskId: string): Task => {
    const task = getTask(db, taskId);
    if (!task) throw notFound("No such task.");
    return task;
  };

  const mustProject = (task: Task): Project => {
    const project = getProject(db, task.projectId);
    if (!project) throw notFound("The task's project no longer exists.");
    return project;
  };

  /** Task history: call only inside the transaction that makes the change it records. */
  function appendEvent(taskId: string, at: number, event: Pick<TaskEvent, "kind" | "data">) {
    insertRow(db, "task_events", taskEventToRow({ ...event, taskId, createdAt: at }));
  }

  const statusEvent = (from: TaskStatus | null, task: Task): Pick<TaskEvent, "kind" | "data"> => ({
    kind: "status",
    data: {
      from,
      to: task.status,
      attention: task.status === "needs_you" ? (task.attention?.kind ?? null) : null,
    },
  });

  let updateSql: string | null = null;
  /**
   * The one place a task row changes. Saves the change with its history rows in one
   * transaction, then emits `task.updated` — only when something changed, unless forced.
   */
  function write(
    taskId: string,
    change: Partial<Omit<Task, "roomId">>,
    options: WriteOptions = {},
  ): Task {
    const current = mustTask(taskId);
    const next: Task = { ...current, ...change };
    if (change.status === "working" && current.status !== "working") next.activityAt = Date.now();
    const pendingActivity = next.status !== current.status ? lives.get(taskId)?.activity : null;
    if (pendingActivity) next.activityAt = Math.max(next.activityAt, pendingActivity.at);
    if (change.attention?.kind === "failed") {
      const detail = change.attention.detail;
      const knownDetail =
        detail === CHECKS_COULD_NOT_RUN || Object.values(FAILED_DETAIL).includes(detail);
      next.attention = { kind: "failed", detail: knownDetail ? detail : failureSummary(detail) };
    }
    const unchanged = isDeepStrictEqual(next, current);
    if (unchanged && !options.force && !options.check) return current;
    next.updatedAt = Date.now();
    const row = taskToRow(next);
    // room_id belongs to the room service, which writes it on its own (section 9).
    updateSql ??= `UPDATE tasks SET ${Object.keys(row)
      .filter((c) => c !== "id" && c !== "room_id")
      .map((c) => `${c} = $${c}`)
      .join(", ")} WHERE id = $id`;
    const sql = updateSql;
    transaction(db, () => {
      db.query<unknown, [Record<string, string | number | null>]>(sql).run({ ...row });
      if (next.status !== current.status) {
        appendEvent(taskId, next.updatedAt, statusEvent(current.status, next));
      }
      if (options.check)
        appendEvent(taskId, next.updatedAt, { kind: "check", data: options.check });
    });
    const saved = mustTask(taskId);
    // A status write carries the latest activity; a later heartbeat must not reorder Review.
    if (pendingActivity) {
      if (pendingActivity.timer) clearTimeout(pendingActivity.timer);
      pendingActivity.timer = null;
      pendingActivity.writtenAt = Date.now();
    }
    bus.emit("task.updated", { task: saved });
    // A slot freed up (section 19): a waiting task may start.
    if (
      current.status === "working" &&
      saved.status !== "working" &&
      (saved.parentTaskId === null || isPart(saved))
    ) {
      scheduleRelease(saved.projectId);
    }
    return saved;
  }

  const accessOf = (taskId: string): BlockAccess =>
    db.query<{ access: string }, [string]>("SELECT access FROM tasks WHERE id = ?1").get(taskId)
      ?.access === "read"
      ? "read"
      : "write";

  const setupDone = (taskId: string): boolean =>
    db
      .query<{ setup_done: number }, [string]>("SELECT setup_done FROM tasks WHERE id = ?1")
      .get(taskId)?.setup_done === 1;

  const setSetupDone = (taskId: string, done: boolean) =>
    db.query("UPDATE tasks SET setup_done = ?2 WHERE id = ?1").run(taskId, done ? 1 : 0);

  /** Section 21: what copyFiles placed, so it is never counted, committed or pushed. */
  const addCopiedFiles = (taskId: string, paths: string[]) =>
    db
      .query(
        `UPDATE tasks SET copied_files = (
           SELECT json_group_array(value) FROM (
             SELECT value FROM json_each(coalesce(copied_files, '[]'))
             UNION SELECT value FROM json_each(?2)
           )
         ) WHERE id = ?1`,
      )
      .run(taskId, JSON.stringify(paths));

  // ─── Slots and budgets (section 19) ────────────────────────────────────────────────────

  const WAITING_FOR_SLOT = "Waiting for a free slot";

  const waitingForSlot = (taskId: string): boolean =>
    (db
      .query<{ at: number | null }, [string]>(
        "SELECT slot_requested_at AS at FROM tasks WHERE id = ?1",
      )
      .get(taskId)?.at ?? null) !== null;

  const setSlotRequest = (taskId: string, at: number | null) =>
    db.query("UPDATE tasks SET slot_requested_at = ?2 WHERE id = ?1").run(taskId, at);

  /** Strictly later than every waiting task, so the queue keeps its order across restarts. */
  const nextSlotStamp = () =>
    Math.max(
      Date.now(),
      (db.query<{ at: number | null }, []>("SELECT MAX(slot_requested_at) AS at FROM tasks").get()
        ?.at ?? 0) + 1,
    );

  /**
   * Tasks working in the project: a flow card counts once, its blocks not at all; an
   * assembly's parts count each, its card not at all (section 22).
   */
  const workingCount = (projectId: string, exceptId: string) =>
    db
      .query<{ n: number }, [string, string]>(
        `SELECT COUNT(*) AS n FROM tasks t
         WHERE t.project_id = ?1 AND t.id != ?2 AND t.status = 'working' AND t.archived_at IS NULL
           AND ((t.parent_task_id IS NULL AND t.kind != 'assembly')
             OR EXISTS (SELECT 1 FROM assembly_parts p WHERE p.task_id = t.id))`,
      )
      .get(projectId, exceptId)?.n ?? 0;

  /** Starts waiting tasks of the project, first come first served, while slots are free. */
  function releaseSlots(projectId: string): void {
    if (disposed) return;
    const project = getProject(db, projectId);
    if (!project) return;
    const max = settingsFor(project).limits.maxWorkingTasks;
    for (;;) {
      const next = db
        .query<{ id: string }, [string]>(
          "SELECT id FROM tasks WHERE project_id = ?1 AND slot_requested_at IS NOT NULL ORDER BY slot_requested_at, rowid LIMIT 1",
        )
        .get(projectId);
      if (!next || workingCount(projectId, next.id) >= max) return;
      setSlotRequest(next.id, null);
      const task = getTask(db, next.id);
      if (!task || task.archivedAt !== null || task.status !== "todo") continue;
      try {
        // A failure of the start steps is recorded on the task by `begin`.
        begin(next.id, "start").done.catch(() => {});
      } catch (error) {
        write(next.id, {
          status: "needs_you",
          attention: {
            kind: "failed",
            detail:
              oneLine(`The task could not start: ${messageOf(error)}`, DETAIL_MAX) ??
              "The task could not start.",
          },
          activity: null,
        });
      }
    }
  }

  /** After the current change has been announced, never inside it. */
  const scheduleRelease = (projectId: string) => {
    if (!booted) return;
    queueMicrotask(() => {
      try {
        releaseSlots(projectId);
      } catch (error) {
        console.error(`[tasks] could not start waiting tasks of ${projectId}:`, error);
      }
    });
  };

  const budgetOffset = (taskId: string): number =>
    db
      .query<{ offset: number }, [string]>(
        "SELECT budget_offset AS offset FROM tasks WHERE id = ?1",
      )
      .get(taskId)?.offset ?? 0;

  /** The "Budget reached" line when the task used up its project's token budget, else null. */
  function budgetReached(task: Task): string | null {
    const project = getProject(db, task.projectId);
    const budget = project ? settingsFor(project).limits.taskTokenBudget : null;
    if (budget === null || !task.usage) return null;
    const used = task.usage.totalTokens - budgetOffset(task.id);
    if (used < budget) return null;
    return `Budget reached: ${used.toLocaleString("en-US")} of ${budget.toLocaleString("en-US")} tokens used.`;
  }

  const budgetRefusal = (reached: string) =>
    conflict(`${reached} Raise the project's budget, or continue the task with an override.`);

  const childIds = (taskId: string): string[] =>
    db
      .query<{ id: string }, [string]>("SELECT id FROM tasks WHERE parent_task_id = ?1")
      .all(taskId)
      .map((r) => r.id);

  const ownsWorktree = (taskId: string): boolean =>
    db
      .query<{ own_worktree: number }, [string]>("SELECT own_worktree FROM tasks WHERE id = ?1")
      .get(taskId)?.own_worktree === 1;

  /** The task whose row holds the worktree: the task, or the flow card of a block task. */
  const ownerIdOf = (task: Task): string =>
    task.parentTaskId !== null && !ownsWorktree(task.id) ? task.parentTaskId : task.id;

  function liveOf(taskId: string): Live {
    let live = lives.get(taskId);
    if (!live) {
      live = {
        run: null,
        check: null,
        setup: null,
        checkRounds: 0,
        work: new Set(),
        pending: new Map(),
        toolTitles: new Map(),
        turnId: null,
        endedTurnId: null,
        activity: null,
      };
      lives.set(taskId, live);
    }
    return live;
  }

  /** Remembers work in flight until it settles, so `halt` can wait for it. */
  function track(live: Live, work: Promise<unknown>) {
    const settled = work.then(
      () => {},
      () => {},
    );
    live.work.add(settled);
    settled.then(() => live.work.delete(settled));
  }

  function taskOfSession(sessionId: string): string | null {
    if (sessionTasks.has(sessionId)) return sessionTasks.get(sessionId) ?? null;
    const session = getSession(db, sessionId);
    if (session) sessionTasks.set(sessionId, session.taskId);
    return session?.taskId ?? null;
  }

  const prompted = (sessionId: string) => listTurns(db, sessionId).length > 0;

  function turnBusy(taskId: string): boolean {
    const session = getTaskSession(db, taskId);
    return session !== null && sessions.isBusy(session.id);
  }

  function notice(sessionId: string, level: "info" | "error", text: string) {
    try {
      sessions.addNotice(sessionId, { level, text });
    } catch (error) {
      // A lost notice must not stop the status update that follows it.
      console.error("[tasks] could not add a notice:", error);
    }
  }

  // ─── Workspaces ────────────────────────────────────────────────────────────────────────

  /** Tasks sharing a key work in the same folder: a flow card's blocks, or one project folder. */
  function workspaceKey(task: Task): string {
    if (task.isolation === "none") {
      const path = getProject(db, task.projectId)?.path;
      return `dir:${path === undefined ? "" : pathKey(path)}`;
    }
    return `tree:${ownerIdOf(task)}`;
  }

  /** The folder a task writes in: its project folder without isolation, else its worktree. */
  function writeFolder(task: Task): string {
    if (task.isolation === "none") return resolve(getProject(db, task.projectId)?.path ?? "");
    return join(worktreesDir, ownerIdOf(task));
  }

  const sameOrNested = (a: string, b: string) => isSameOrInside(a, b) || isInside(b, a);

  /**
   * Section 7: one task with write access active per workspace. Workspaces are compared by
   * folder, equal or one inside the other, so projects in nested folders count as one.
   */
  function assertWriterFree(task: Task) {
    if (accessOf(task.id) !== "write") return;
    assembly?.beforeWrite?.(task);
    const folder = writeFolder(task);
    const writers = db
      .query<{ id: string }, [string]>(
        "SELECT id FROM tasks WHERE id != ?1 AND kind = 'single' AND access = 'write' AND archived_at IS NULL",
      )
      .all(task.id);
    for (const { id } of writers) {
      const other = getTask(db, id);
      if (!other || !sameOrNested(folder, writeFolder(other))) continue;
      if (other.status === "working" || turnBusy(id)) {
        throw conflict(
          `"${other.title}" is already changing files in this workspace. Wait for it or stop it first.`,
        );
      }
    }
  }

  /** Runs `fn` alone for one workspace, so two block tasks never create or set it up twice. */
  async function withWorkspaceLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const previous = locks.get(key) ?? Promise.resolve();
    let release = () => {};
    const tail = previous.then(() => new Promise<void>((resolve) => (release = resolve)));
    locks.set(key, tail);
    await previous;
    try {
      return await fn();
    } finally {
      release();
      if (locks.get(key) === tail) locks.delete(key);
    }
  }

  interface Workspace {
    cwd: string;
    /** The task whose row holds the worktree: the task itself, or its flow card. */
    ownerId: string;
    setupNeeded: boolean;
    /** What copyFiles copied into the worktree this time, and what it left out. */
    copied: ReturnType<typeof copyMatchingFiles> | null;
  }

  /** What copyFiles did, as the notice a task's or flow card's chat shows; null for nothing. */
  function copiedNotice(copied: Workspace["copied"]): string | null {
    if (!copied || copied.copied.length + copied.skipped.length === 0) return null;
    return [
      ...(copied.copied.length > 0
        ? [`Copied into the worktree: ${copied.copied.join(", ")}`]
        : []),
      ...copied.skipped.map((s) => `Not copied: ${s.path} (${s.reason})`),
    ].join("\n");
  }

  /** A flow card never prompts an engine: its chat only holds notices (engine id ""). */
  function cardSession(taskId: string, cwd: string): Session {
    return (
      getTaskSession(db, taskId) ??
      sessions.create({
        kind: "task",
        taskId,
        engineId: "",
        cwd,
        model: null,
        engineMode: null,
        autonomy: "ask",
        role: "crew",
        preamble: null,
        agentId: null,
      })
    );
  }

  /** A flow card's copyFiles report, on its chat, as a task's first prompt posts it. */
  function noticeCardCopies(task: Task, workspace: Workspace): void {
    if (task.kind !== "flow" && task.kind !== "assembly") return;
    const text = copiedNotice(workspace.copied);
    if (text) notice(cardSession(task.id, workspace.cwd).id, "info", text);
  }

  async function prepareWorkspace(
    task: Task,
    project: Project,
    settings: ProjectSettings,
  ): Promise<Workspace> {
    if (!existsSync(project.path)) {
      throw new Error(`The project folder ${project.path} no longer exists.`);
    }
    if (task.isolation === "none")
      return { cwd: project.path, ownerId: task.id, setupNeeded: false, copied: null };
    const repo = await repoOf(project.path);
    if (!repo) throw new Error(`${project.path} is no longer a git repository.`);
    const ownerId = ownerIdOf(task);
    const owner = ownerId === task.id ? task : mustTask(ownerId);
    if (!owner.baseSha) throw new Error("The task has no base commit to start from.");
    const path = owner.worktreePath ?? join(worktreesDir, owner.id);
    const branch = owner.branch ?? branchName(owner.title, owner.id, settings.branchTemplate);
    const created = owner.existingBranch
      ? await reattachWorktree(repo.root, path, owner.existingBranch)
      : await ensureWorktree(repo.root, path, branch, owner.baseSha, owner.kind === "assembly");
    if (created) setSetupDone(owner.id, false);
    if (!getTask(db, owner.id)) {
      // A delete finished while the worktree was being made: nothing else will remove it.
      await removeWorkspace({ ...owner, worktreePath: path, branch }, new Set([owner.id]));
      throw new Error("The task was deleted while it was starting.");
    }
    write(owner.id, { worktreePath: path, branch });
    if (owner.id !== task.id) write(task.id, { worktreePath: path, branch });
    const cwd = join(path, repo.prefix);
    if (!created) await verifyTaskWorktree(mustTask(task.id), project.path, cwd);
    // Until the worktree's setup is done; existing files are never overwritten, so a retry
    // after a failed start copies only what is still missing.
    const copy =
      settings.copyFiles.length > 0 && !setupDone(owner.id)
        ? copyMatchingFiles(project.path, cwd, settings.copyFiles)
        : null;
    if (copy && copy.copied.length > 0) {
      const paths = copy.copied.map((rel) => `${repo.prefix}${rel}`);
      for (const id of new Set([owner.id, task.id])) addCopiedFiles(id, paths);
    }
    // In a worktree made before, "already has it" is an earlier copy of ours: not news.
    const copied =
      copy && !created
        ? { ...copy, skipped: copy.skipped.filter((s) => s.reason !== ALREADY_IN_WORKTREE) }
        : copy;
    return {
      cwd,
      ownerId: owner.id,
      setupNeeded: settings.setupCommand !== null && !setupDone(owner.id),
      copied,
    };
  }

  /** The folder the agent and the check command run in. */
  async function taskCwd(task: Task, project: Project): Promise<string> {
    if (task.isolation === "none" || task.worktreePath === null) return project.path;
    const cwd = join(task.worktreePath, (await repoOf(project.path))?.prefix ?? "");
    await verifyTaskWorktree(task, project.path, cwd);
    return cwd;
  }

  /** Runs the setup command and posts its report as a notice on the session. */
  async function runSetup(
    taskId: string,
    sessionId: string,
    command: string,
    workspace: Workspace,
    signal: AbortSignal,
  ): Promise<SetupRun> {
    write(taskId, { activity: "Running setup" });
    const outcome = await runShellCommand(command, {
      cwd: workspace.cwd,
      // The command must work on the task's folder, never a repository the core's
      // environment points git at.
      env: { ...withoutRepoVariables(), VATAHA_WORKSPACE_ID: workspace.ownerId },
      timeoutMs: setupTimeoutMs,
      tailBytes: L.CHECK_OUTPUT_TAIL_BYTES,
      signal,
    });
    if (outcome.aborted) return { status: "stopped" };
    const ok = outcome.exitCode === 0;
    const report = commandNotice("setup", command, outcome, setupTimeoutMs);
    notice(sessionId, ok ? "info" : "error", report);
    if (!ok) {
      const reason = outcome.timedOut
        ? "The setup command ran out of time."
        : `The setup command failed with exit code ${outcome.exitCode ?? "unknown"}.`;
      return { status: "failed", reason, report };
    }
    setSetupDone(workspace.ownerId, true);
    write(taskId, { activity: null });
    return { status: "done" };
  }

  function preambleFor(task: Task, access: BlockAccess | "workspace"): string {
    const room = task.roomId ? getRoom(db, task.roomId) : null;
    const teammates = room
      ? listRoomMembers(db, room.id)
          .filter((m) => m.taskId !== task.id)
          .map((m) => ({ handle: m.handle, title: getTask(db, m.taskId)?.title ?? "" }))
      : [];
    return crewPreamble({
      access,
      isolation: task.isolation,
      instructions: "",
      room: room ? { name: room.name, teammates } : null,
      part: isPart(task),
    });
  }

  // ─── Starting ──────────────────────────────────────────────────────────────────────────

  /** The agent a session was made for; null for sessions from before the core recorded it. */
  function sessionAgentId(sessionId: string): string | null {
    const row = db
      .query<{ agent_id: string | null }, [string]>("SELECT agent_id FROM sessions WHERE id = ?1")
      .get(sessionId);
    return row?.agent_id ?? null;
  }

  /** Whether the session was made for this agent, after the agent's last edit. */
  function launchedAsAgent(session: Session, agent: Agent): boolean {
    const saved = db
      .query<{ agent_revision: number | null }, [string]>(
        "SELECT agent_revision FROM sessions WHERE id = ?1",
      )
      .get(session.id);
    return sessionAgentId(session.id) === agent.id && saved?.agent_revision === agent.revision;
  }

  function createTaskSession(task: Task, agent: Agent, cwd: string): Session {
    const engine = deps.engines?.get(agent.engineId);
    const access = accessOf(task.id);
    const autonomy = access === "read" ? "ask" : agent.autonomy;
    const effectiveAccess = engine?.driver === "exec" && autonomy === "ask" ? "read" : access;
    // Codex ACP can edit without a permission request in auto mode, even under Ask first.
    const engineMode =
      access === "read" && engine?.driver === "acp" && engine.exec?.adapter === "codex"
        ? "read-only"
        : agent.engineMode;
    const approvedExtras = db
      .query<{ launch_extras: string }, [string]>(
        "SELECT launch_extras FROM task_start_agents WHERE task_id = ?1",
      )
      .get(task.id);
    const session = sessions.create({
      ...(approvedExtras
        ? { extras: launchExtrasSchema.parse(JSON.parse(approvedExtras.launch_extras)) }
        : {}),
      kind: "task",
      taskId: task.id,
      engineId: agent.engineId,
      cwd,
      model: agent.model,
      engineMode,
      // Section 19: a task with read access never runs freely; the user decides each
      // command (the built-in read-only rules answer "ask").
      autonomy,
      role: "crew",
      preamble: preambleFor(task, autonomy === "workspace" ? "workspace" : effectiveAccess),
      agentId: agent.id,
      launch: {
        agentId: agent.id,
        agentRevision: agent.revision,
        skillsSupported: engine ? skillEngine(engine) !== null : false,
        name: agent.name,
        color: agent.color,
        engineId: agent.engineId,
        engineLabel: engine?.label ?? agent.engineId,
        driver: engine?.driver ?? null,
        model: agent.model,
        engineMode,
        autonomy,
        instructions: agent.instructions,
        skills: agent.skills,
      },
    });
    sessionTasks.set(session.id, task.id);
    // Section 19: rules act on the requests an engine sends; a command-line engine sends
    // none, so say so once, before its first turn, where a deny rule would be expected.
    const rules = settingsFor(mustProject(task)).rules;
    if (engine && !engine.followsRules && rules.some((r) => r.decision === "deny")) {
      notice(session.id, "info", rulesCannotStop(engine.label));
    }
    return session;
  }

  /** A fresh session for the task's new agent, and the session that ran before it. */
  type Takeover = { session: Session; previous: string };

  /**
   * Where the next turn goes when the task's agent changed after another agent's session ran:
   * a fresh session for the new agent, in the same workspace (or the one made earlier whose
   * first prompt did not get through), and the session that ran before. Null when the
   * current session stays.
   */
  function takeoverLaunch(task: Task) {
    const agent = task.agentId ? getAgent(db, task.agentId) : null;
    if (!task.refreshLaunch) return agent ? { agent, handoff: undefined } : null;
    const row = db
      .query<{ agent: string; handoff_context: string | null }, [string]>(
        "SELECT agent, handoff_context FROM task_start_agents WHERE task_id = ?1",
      )
      .get(task.id);
    if (!row || !agent)
      throw conflict("The approved Agent is unavailable. Review the next-run settings again.");
    const approved = agentSchema.parse(JSON.parse(row.agent));
    if (approved.id !== agent.id)
      throw conflict(
        "The task's Agent changed after approval. Review the next-run settings again.",
      );
    requireRevision(agent.revision, approved.revision);
    return {
      agent: approved,
      handoff: refreshTaskLaunchSchema.shape.handoff.parse(row.handoff_context ?? undefined),
    };
  }

  function takeoverSession(task: Task): Takeover | null {
    const session = getTaskSession(db, task.id);
    const agent = takeoverLaunch(task)?.agent;
    if (!session || !agent) return null;
    const owner = sessionAgentId(session.id);
    if (prompted(session.id)) {
      return !task.refreshLaunch && (owner === null || owner === agent.id)
        ? null
        : { session, previous: session.id };
    }
    const previous = db
      .query<{ id: string }, [string, string]>(
        `SELECT s.id FROM sessions s WHERE s.task_id = ?1 AND s.id != ?2
           AND EXISTS (SELECT 1 FROM turns t WHERE t.session_id = s.id)
         ORDER BY s.created_at DESC, s.rowid DESC LIMIT 1`,
      )
      .get(task.id, session.id);
    return previous
      ? {
          session,
          previous: previous.id,
        }
      : null;
  }

  /**
   * The takeover's first prompt: the task's prompt, the handover line, the user's message if
   * there is one, then the messages the previous session still held, which then read as sent.
   * The chat shows the new message alone, after one line saying what else went with it.
   */
  async function promptTakeover(
    task: Task,
    takeover: Takeover,
    input: PromptInput | null,
    signal?: AbortSignal,
  ): Promise<void> {
    const held = sessions.queuedTexts(takeover.previous);
    await sessions.stop(takeover.previous);
    const current = mustTask(task.id);
    const launch = takeoverLaunch(current);
    if (!launch) throw new Error("The task's agent was deleted. Choose another agent.");
    const { agent, handoff } = launch;
    const session =
      !prompted(takeover.session.id) && launchedAsAgent(takeover.session, agent)
        ? takeover.session
        : createTaskSession(current, agent, takeover.session.cwd);
    const settings = {
      instructions: agent.instructions,
      skills: session.launch?.skillsSupported ? agent.skills : [],
    };
    const messages = input ? [input.text, ...held] : held;
    await sessions.prompt(session.id, {
      ...(input ?? { origin: "user" }),
      text: composeLaunchPrompt(settings, handoverPrompt(task.prompt, messages, handoff)),
      shown: composeLaunchPrompt(settings, input?.text ?? "") || null,
    });
    sessions.addNotice(session.id, {
      level: "info",
      text: handoverNotice(agent.name, held.length, Boolean(handoff)),
    });
    sessions.takeQueued(takeover.previous);
    db.query("DELETE FROM task_start_agents WHERE task_id = ?1").run(task.id);
    if (signal?.aborted) await sessions.cancel(session.id);
  }

  /** Workspace, session, setup command, then the task's prompt. */
  async function runFirstPrompt(taskId: string, signal: AbortSignal): Promise<void> {
    const task = mustTask(taskId);
    const project = mustProject(task);
    const approved = db
      .query<{ agent: string }, [string]>("SELECT agent FROM task_start_agents WHERE task_id = ?1")
      .get(taskId);
    const approvedAgent = approved
      ? agentSchema.parse(JSON.parse(approved.agent))
      : task.agentId
        ? getAgent(db, task.agentId)
        : null;
    if (approved && approvedAgent?.id !== task.agentId)
      throw conflict("The task's agent changed after approval.");
    const settings = settingsFor(project);
    const sessionId = await withWorkspaceLock(workspaceKey(task), async () => {
      const workspace = await prepareWorkspace(task, project, settings);
      if (signal.aborted) return null;
      const launchAgent = approved
        ? approvedAgent
        : task.agentId
          ? getAgent(db, task.agentId)
          : null;
      const agent = launchAgent;
      let session = getTaskSession(db, taskId);
      // A session that never got its prompt is reused only while it would launch exactly as
      // the task's agent says now: same agent, not edited since the session was made.
      if (!session || !agent || !launchedAsAgent(session, agent)) {
        if (!agent) throw new Error("The task's agent was deleted. Choose another agent.");
        session = createTaskSession(task, agent, workspace.cwd);
      }
      const copiedText = copiedNotice(workspace.copied);
      if (copiedText) notice(session.id, "info", copiedText);
      if (workspace.setupNeeded && settings.setupCommand !== null) {
        const setup = await runSetup(taskId, session.id, settings.setupCommand, workspace, signal);
        if (setup.status === "stopped") return null;
        if (setup.status === "failed") throw new Error(setup.reason);
      }
      return session.id;
    });
    if (sessionId === null || signal.aborted) return;
    if (sessions.release(sessionId)) return;
    const current = mustTask(taskId);
    const agent = approved ? approvedAgent : current.agentId ? getAgent(db, current.agentId) : null;
    if (!agent) throw new Error("The task's agent was deleted. Choose another agent.");
    let session = getTaskSession(db, taskId);
    if (!session) throw new Error("The task session is missing. Try starting it again.");
    if (!launchedAsAgent(session, agent)) session = createTaskSession(current, agent, session.cwd);
    const imported = db
      .query<
        { source: string; context: string; agent_id: string; agent_revision: number },
        [string]
      >(
        "SELECT source, context, agent_id, agent_revision FROM task_chat_imports WHERE task_id = ?1 AND context IS NOT NULL",
      )
      .get(task.id);
    // A draft or a start waiting for a slot can outlive the approved recipient.
    const sendContext =
      imported && imported.agent_id === agent.id && imported.agent_revision === agent.revision;
    const prompt = composeLaunchPrompt(
      {
        instructions: agent.instructions,
        skills: session.launch?.skillsSupported ? agent.skills : [],
      },
      task.prompt,
    );
    await sessions.prompt(session.id, {
      text: sendContext
        ? `${handoffReference(importedChatSchema.shape.context.parse(imported.context))}\n\n${prompt}`
        : prompt,
      ...(sendContext ? { shown: prompt } : {}),
      origin: task.flowBlockId ? "flow" : "user",
    });
    if (imported) {
      db.query("UPDATE task_chat_imports SET context=NULL WHERE task_id=?1").run(task.id);
      notice(
        session.id,
        "info",
        sendContext
          ? `Sent reviewed context from ${imported.source === "codex" ? "Codex" : "Claude Code"} with the first message.`
          : "The agent changed before launch. The imported chat was left out. Paste any context you want to share in a new message.",
      );
    }
    db.query("DELETE FROM task_start_agents WHERE task_id = ?1").run(taskId);
    if (signal.aborted) await sessions.cancel(session.id);
  }

  async function continueSession(sessionId: string, signal: AbortSignal): Promise<void> {
    if (sessions.release(sessionId)) return;
    await sessions.prompt(sessionId, { text: CONTINUE_PROMPT, origin: "user" });
    if (signal.aborted) await sessions.cancel(sessionId);
  }

  /** A task past its budget continues: held messages go out, or the finished turn's checks run. */
  function continueAfterBudget(taskId: string, sessionId: string, live: Live) {
    write(taskId, { status: "working", attention: null, activity: null });
    if (sessions.release(sessionId)) return { task: mustTask(taskId), done: Promise.resolve() };
    const done = runCheckGate(taskId, sessionId);
    track(live, done);
    return { task: mustTask(taskId), done };
  }

  function begin(
    taskId: string,
    mode: "start" | "resume",
    options: {
      overrideBudget?: boolean;
      agent?: Agent;
      extras?: LaunchExtras;
      automatic?: boolean;
    } = {},
  ): { task: Task; done: Promise<void> } {
    refuseIfLifecycleBusy(taskId);
    const task = mustTask(taskId);
    if (task.archivedAt !== null) throw conflict("The task is archived.");
    if (task.kind === "flow") throw conflict("A flow card runs through its flow.");
    if (task.kind === "assembly") throw conflict("An assembly runs through its parts.");
    const live = liveOf(taskId);
    if (live.run) throw conflict("The task is already starting.");
    if (mode === "start" && task.status !== "todo") {
      throw conflict("The task has already started. Send it a message or continue it instead.");
    }
    const session = getTaskSession(db, taskId);
    const resumable =
      task.status === "needs_you" &&
      (task.attention?.kind === "failed" ||
        task.attention?.kind === "interrupted" ||
        task.attention?.kind === "budget");
    if (mode === "resume" && !resumable) {
      throw conflict("Only a failed or interrupted task, or one past its budget, can continue.");
    }
    // Section 19: past the budget, only a raised budget or an explicit override continues.
    const overBudget = mode === "resume" ? budgetReached(task) : null;
    if (overBudget && !options.overrideBudget) throw budgetRefusal(overBudget);
    const reached = session !== null && prompted(session.id);
    if (!reached && !(task.agentId && getAgent(db, task.agentId))) {
      throw conflict("The task has no agent. Choose one first.");
    }
    assertWriterFree(task);
    // Section 22: a part's branch is cut from the verified tip when it first starts.
    const partBase =
      mode === "start" && assembly && isPart(task) && task.worktreePath === null
        ? assembly.partStarting(task)
        : null;
    if (overBudget) {
      db.query("UPDATE tasks SET budget_offset = ?2 WHERE id = ?1").run(
        taskId,
        task.usage?.totalTokens ?? 0,
      );
    }
    if (
      mode === "resume" &&
      task.attention?.kind === "budget" &&
      session !== null &&
      reached &&
      !task.refreshLaunch
    ) {
      return continueAfterBudget(taskId, session.id, live);
    }
    if (partBase !== null && partBase !== task.baseSha) write(taskId, { baseSha: partBase });
    if (options.agent) {
      if (options.agent.id !== task.agentId)
        throw conflict("The task's agent changed after approval.");
      db.query(
        "INSERT INTO task_start_agents (task_id, agent, launch_extras) VALUES (?1, ?2, ?3) ON CONFLICT(task_id) DO UPDATE SET agent = excluded.agent, launch_extras = excluded.launch_extras, handoff_context = NULL",
      ).run(
        taskId,
        JSON.stringify(options.agent),
        JSON.stringify(
          options.extras ?? deps.launchExtras?.(options.agent.id) ?? { args: [], env: {} },
        ),
      );
    }
    // Section 19: past the project's limit of working tasks, a start waits in To do.
    if (mode === "start" && (task.parentTaskId === null || isPart(task))) {
      if (waitingForSlot(taskId)) return { task, done: Promise.resolve() };
      const max = settingsFor(mustProject(task)).limits.maxWorkingTasks;
      if (workingCount(task.projectId, taskId) >= max) {
        setSlotRequest(taskId, nextSlotStamp());
        const waiting = write(taskId, { activity: WAITING_FOR_SLOT }, { force: true });
        return { task: waiting, done: Promise.resolve() };
      }
    }
    // Another agent's session ran: the new agent starts afresh with the task's prompt.
    const takeover = mode === "resume" ? takeoverSession(task) : null;

    if (!options.automatic) clearAutoResume(taskId);
    const controller = new AbortController();
    live.run = controller;
    const updated = write(taskId, {
      status: "working",
      attention: null,
      activity: reached ? null : "Preparing workspace",
    });
    const work = takeover
      ? promptTakeover(task, takeover, null, controller.signal)
      : session !== null && reached
        ? continueSession(session.id, controller.signal)
        : runFirstPrompt(taskId, controller.signal);
    const done = work
      .catch((error: unknown) => {
        // A stop is not a failure: `stop` has already set the status.
        if (controller.signal.aborted) return;
        write(taskId, {
          status: "needs_you",
          attention: {
            kind: "failed",
            detail: oneLine(messageOf(error), DETAIL_MAX) ?? "The task could not start.",
          },
          activity: null,
        });
        throw error;
      })
      .finally(() => {
        if (live.run === controller) live.run = null;
      });
    track(live, done);
    return { task: updated, done };
  }

  // ─── Status derivation ─────────────────────────────────────────────────────────────────

  const firstPending = (live: Live): Attention | null => live.pending.values().next().value ?? null;

  const roomPaused = (room: Room): Attention => ({
    kind: "room_paused",
    detail: room.pauseReason ?? `The room "${room.name}" is paused.`,
  });

  /** The agent stopped: `review`, unless the task's room is paused. */
  function finalize(taskId: string, extra: Partial<Task> = {}, options: WriteOptions = {}) {
    const task = mustTask(taskId);
    const room = task.roomId ? getRoom(db, task.roomId) : null;
    write(
      taskId,
      room?.paused
        ? { ...extra, status: "needs_you", attention: roomPaused(room), activity: null }
        : { ...extra, status: "review", attention: null, activity: null },
      options,
    );
  }

  /** Section 7: run the project's check command and send failures back, at most CHECK_MAX_ROUNDS times. */
  async function checkGate(taskId: string, sessionId: string): Promise<void> {
    const task = mustTask(taskId);
    const project = getProject(db, task.projectId);
    const settings = project ? settingsFor(project) : null;
    const command = settings?.checkCommand ?? null;
    // A read-only block changes nothing, so there is nothing for the gate to check.
    if (!project || !settings || command === null || accessOf(taskId) === "read") {
      finalize(taskId, {}, { force: true });
      if (project && settings && command === null && accessOf(taskId) === "write") {
        assembly?.partReady(taskId);
      }
      return;
    }
    const checkTimeoutMs = deps.checkTimeoutMs ?? settings.limits.checkTimeoutMs;
    const live = liveOf(taskId);
    const controller = new AbortController();
    live.check?.abort();
    live.check = controller;
    write(
      taskId,
      { status: "working", attention: null, activity: "Running checks" },
      { force: true },
    );

    const started = Date.now();
    let outcome: ShellResult;
    try {
      const cwd = await taskCwd(task, project);
      if (!existsSync(cwd)) throw new Error(`the folder ${cwd} no longer exists.`);
      if (controller.signal.aborted) return;
      const run = async () => {
        const testDir = mkdtempSync(join(tmpdir(), "vataha-check-"));
        try {
          return await runShellCommand(command, {
            cwd,
            env: {
              ...withoutRepoVariables(),
              VATAHA_WORKSPACE_ID: ownerIdOf(task),
              VATAHA_TEST_DIR: testDir,
            },
            timeoutMs: checkTimeoutMs,
            tailBytes: L.CHECK_OUTPUT_TAIL_BYTES,
            signal: controller.signal,
          });
        } finally {
          rmSync(testDir, { recursive: true, force: true });
        }
      };
      outcome =
        assembly && isPart(task) ? await assembly.aroundPartCheck(task, cwd, run) : await run();
    } catch (error) {
      // The command never started (missing folder, spawn error): not a failed check, so no
      // fix round is spent and nothing goes to the agent.
      if (controller.signal.aborted) return;
      const reason = messageOf(error);
      notice(sessionId, "error", `The check command could not run: ${reason}`);
      write(taskId, {
        status: "needs_you",
        attention: {
          kind: "failed",
          detail: CHECKS_COULD_NOT_RUN,
        },
        activity: null,
      });
      return;
    } finally {
      if (live.check === controller) live.check = null;
    }
    // Stopped by the user, or a new turn started while the command ran: the result is stale.
    if (controller.signal.aborted) return;

    const rounds = live.checkRounds;
    const passed = outcome.exitCode === 0;
    const check: CheckResult = { round: rounds, passed, durationMs: Date.now() - started };
    if (passed) {
      notice(sessionId, "info", commandNotice("check", command, { ...outcome, outputTail: "" }, 0));
      finalize(taskId, { checks: { status: "passed", rounds } }, { check });
      assembly?.partReady(taskId);
      return;
    }
    const summary = commandNotice("check", command, outcome, checkTimeoutMs);
    if (rounds >= settings.limits.checkRounds) {
      notice(sessionId, "error", summary);
      finalize(taskId, { checks: { status: "failed", summary, rounds } }, { check });
      return;
    }
    // The fix turn writes like any other turn, so it waits for the workspace like one.
    try {
      assertWriterFree(mustTask(taskId));
    } catch (error) {
      notice(sessionId, "error", summary);
      write(
        taskId,
        {
          status: "needs_you",
          attention: {
            kind: "failed",
            detail:
              oneLine(
                `The check failed and was not sent to the agent: ${messageOf(error)}`,
                DETAIL_MAX,
              ) ?? "The check failed and was not sent to the agent.",
          },
          checks: { status: "failed", summary, rounds },
          activity: null,
        },
        { check },
      );
      return;
    }
    live.checkRounds = rounds + 1;
    write(
      taskId,
      { checks: { status: "failed", summary, rounds: rounds + 1 }, activity: null },
      { check },
    );
    try {
      await sessions.prompt(sessionId, {
        text: checkFixPrompt(command, outcome, checkTimeoutMs),
        origin: "check",
      });
    } catch (error) {
      write(taskId, {
        status: "needs_you",
        attention: {
          kind: "failed",
          detail: `The check output could not reach the agent: ${oneLine(messageOf(error), DETAIL_MAX)}`,
        },
        activity: null,
      });
    }
  }

  /** The check gate after a completed turn; a crash of the gate itself is recorded on the task. */
  function runCheckGate(taskId: string, sessionId: string): Promise<void> {
    return checkGate(taskId, sessionId).catch((error: unknown) => {
      console.error(`[tasks] the check gate of ${taskId} failed:`, error);
      if (!getTask(db, taskId)) return;
      write(taskId, {
        status: "needs_you",
        attention: {
          kind: "failed",
          detail: `The check could not run: ${oneLine(messageOf(error), DETAIL_MAX)}`,
        },
        activity: null,
      });
    });
  }

  function resumeSettings() {
    return providerResumeSettingsSchema.parse(
      getSetting(db, "providerResume") ?? DEFAULT_PROVIDER_RESUME,
    );
  }

  function clearResumeTimer(taskId: string) {
    const timer = resumeTimers.get(taskId);
    if (timer) clearTimeout(timer);
    resumeTimers.delete(taskId);
  }

  function clearAutoResume(taskId: string, stopped: "cancelled" | "disabled" | null = null) {
    clearResumeTimer(taskId);
    const task = getTask(db, taskId);
    if (!task?.autoResume) return;
    const session = getTaskSession(db, taskId);
    if (task.autoResume.at !== null && session)
      notice(
        session.id,
        "info",
        stopped === "disabled"
          ? "Auto-resume cancelled: disabled in Settings. Continue manually when ready."
          : "Auto-resume cancelled.",
      );
    write(taskId, { autoResume: stopped ? { ...task.autoResume, at: null, stopped } : null });
  }

  function armAutoResume(taskId: string) {
    clearResumeTimer(taskId);
    const state = getTask(db, taskId)?.autoResume;
    if (!state || state.at === null || disposed) return;
    const at = state.at;
    const timer = setTimeout(
      () => {
        if (resumeTimers.get(taskId) !== timer || disposed) return;
        resumeTimers.delete(taskId);
        try {
          const task = getTask(db, taskId);
          if (!task || task.autoResume?.at !== at) return;
          if (at > Date.now()) {
            armAutoResume(taskId);
            return;
          }
          if (!resumeSettings().enabled) {
            clearAutoResume(taskId, "disabled");
            return;
          }
          if (
            task.archivedAt !== null ||
            task.status !== "needs_you" ||
            task.attention?.kind !== "failed"
          ) {
            clearAutoResume(taskId, "cancelled");
            return;
          }
          const attempts = task.autoResume.attempts + 1;
          const session = getTaskSession(db, taskId);
          write(taskId, { autoResume: { ...task.autoResume, at: null, attempts } });
          if (session)
            notice(session.id, "info", `Auto-resume fired (${attempts}/${AUTO_RESUME_MAX}).`);
          const { done } = begin(taskId, "resume", { automatic: true });
          done.catch((error: unknown) => resumeFailed(taskId, error));
        } catch (error) {
          resumeFailed(taskId, error);
        }
      },
      Math.max(1, Math.min(at - Date.now(), 2_147_483_647)),
    );
    timer.unref();
    resumeTimers.set(taskId, timer);
  }

  function resumeFailed(taskId: string, error: unknown) {
    const task = getTask(db, taskId);
    if (!task?.autoResume) return;
    clearResumeTimer(taskId);
    write(taskId, { autoResume: { ...task.autoResume, at: null, stopped: "failed" } });
    const session = getTaskSession(db, taskId);
    if (session)
      notice(session.id, "error", `Auto-resume gave up: ${failureSummary(messageOf(error))}`);
  }

  function scheduleAutoResume(taskId: string, sessionId: string, limit: ProviderLimit) {
    const task = mustTask(taskId);
    const settings = resumeSettings();
    const attempts = task.autoResume?.attempts ?? 0;
    const stopped =
      attempts >= AUTO_RESUME_MAX ? "exhausted" : !settings.enabled ? "disabled" : null;
    const source = limit.resetAt === null ? "delay" : "provider";
    const nextAt = Math.max(Date.now(), limit.resetAt ?? Date.now() + settings.delaySeconds * 1000);
    const at = stopped ? null : nextAt;
    write(taskId, { autoResume: { at, attempts, source, stopped } });
    notice(
      sessionId,
      "info",
      stopped === "exhausted"
        ? `Auto-resume gave up after ${AUTO_RESUME_MAX} attempts. Continue manually when ready.`
        : stopped === "disabled"
          ? "Auto-resume disabled in Settings. Continue manually when ready."
          : `Auto-resume scheduled for ${new Date(nextAt).toISOString()} (${attempts + 1}/${AUTO_RESUME_MAX}). ${source === "delay" ? `The engine gave no reset time; using the configured ${settings.delaySeconds} s delay.` : "Using the engine's reset time."}`,
    );
    armAutoResume(taskId);
  }

  function turnFailureNotice(turn: Turn) {
    const row = db
      .query<ItemRow, [string]>(`SELECT * FROM items WHERE turn_id = ?1 AND kind = 'notice'
      AND json_extract(data, '$.level') = 'error' ORDER BY seq DESC LIMIT 1`)
      .get(turn.id);
    const failure = row ? itemFromRow(row) : null;
    return failure?.kind === "notice" ? failure : null;
  }

  function turnFailure(turn: Turn): string {
    return turnFailureNotice(turn)?.text ?? "The turn failed.";
  }

  function onTurn(turn: Turn) {
    const taskId = taskOfSession(turn.sessionId);
    if (!taskId || !getTask(db, taskId)) return;
    const live = liveOf(taskId);
    if (turn.status === "running") {
      if (live.turnId === turn.id) return;
      if (getTask(db, taskId)?.autoResume?.at != null) clearAutoResume(taskId);
      live.turnId = turn.id;
      live.check?.abort();
      live.check = null;
      if (turn.origin !== "check") live.checkRounds = 0;
      const waiting = firstPending(live);
      write(
        taskId,
        waiting
          ? { status: "needs_you", attention: waiting, refreshLaunch: false }
          : { status: "working", attention: null, activity: null, refreshLaunch: false },
        { force: true },
      );
      return;
    }
    if (live.endedTurnId === turn.id) return;
    live.endedTurnId = turn.id;
    live.turnId = null;
    // A question outlives its turn: its answer goes to the agent as a message.
    for (const [requestId, attention] of live.pending) {
      if (attention.kind !== "question") live.pending.delete(requestId);
    }
    live.toolTitles.clear();
    if (turn.status === "completed" || turn.status === "cancelled") clearAutoResume(taskId);
    // Section 19: the turn that reached the budget was allowed to finish; nothing queued
    // starts and the checks wait until the user raises the budget or overrides it.
    const reached = turn.status === "completed" ? budgetReached(mustTask(taskId)) : null;
    if (reached) {
      if (sessions.isBusy(turn.sessionId)) {
        sessions.stop(turn.sessionId).catch((error: unknown) => {
          console.error(`[tasks] could not hold the queue of ${taskId} at its budget:`, error);
        });
      }
      write(
        taskId,
        { status: "needs_you", attention: { kind: "budget", detail: reached }, activity: null },
        { force: true },
      );
      return;
    }
    // A saved question can still be busy, but cannot make an interrupted turn live again.
    if (turn.status === "interrupted") {
      const delivery = listPendingRequests(db, "question").find(
        (item) => item.sessionId === turn.sessionId && item.purpose === "delivery_review",
      );
      write(
        taskId,
        {
          status: "needs_you",
          attention: delivery
            ? questionAttention(delivery.text)
            : { kind: "interrupted", detail: "The turn was interrupted. Continue when ready." },
          activity: null,
        },
        { force: true },
      );
      return;
    }
    // Forced writes: the turn's usage changed the task payload even when its status did not.
    if (sessions.isBusy(turn.sessionId)) {
      const waiting = firstPending(live);
      write(
        taskId,
        waiting
          ? { status: "needs_you", attention: waiting, activity: null }
          : { status: "working", attention: null, activity: null },
        { force: true },
      );
      return;
    }
    switch (turn.status) {
      case "completed":
        track(live, runCheckGate(taskId, turn.sessionId));
        return;
      case "cancelled":
        finalize(taskId, {}, { force: true });
        return;
      case "failed":
        write(
          taskId,
          {
            status: "needs_you",
            attention: {
              kind: "failed",
              detail: (turn.stopReason && FAILED_DETAIL[turn.stopReason]) ?? turnFailure(turn),
            },
            activity: null,
          },
          { force: true },
        );
        {
          const failure = turnFailureNotice(turn);
          const limit = failure?.providerLimit ?? providerLimit(failure?.text ?? "");
          if (limit) scheduleAutoResume(taskId, turn.sessionId, limit);
          else clearAutoResume(taskId);
        }
        return;
    }
  }

  function recordActivity(taskId: string) {
    if (!lives.has(taskId) && !getTask(db, taskId)) return;
    const live = liveOf(taskId);
    const activity = live.activity ?? { at: 0, writtenAt: 0, timer: null };
    live.activity = activity;
    activity.at = Date.now();
    const flush = () => {
      activity.timer = null;
      const task = getTask(db, taskId);
      if (!task || disposed) return;
      write(taskId, { activityAt: Math.max(task.activityAt, activity.at) });
      activity.writtenAt = Date.now();
    };
    const remaining = 5_000 - (Date.now() - activity.writtenAt);
    if (remaining <= 0) {
      if (activity.timer) clearTimeout(activity.timer);
      flush();
    } else if (!activity.timer) {
      activity.timer = setTimeout(() => {
        try {
          flush();
        } catch (error) {
          console.error(`[tasks] could not persist activity for ${taskId}:`, error);
        }
      }, remaining);
    }
  }

  function onItem(item: Item) {
    const taskId = taskOfSession(item.sessionId);
    if (!taskId || !getTask(db, taskId)) return;
    recordActivity(taskId);
    if (item.kind === "agent_message" && item.text.trim() !== "") {
      // Only message starts and completed text: never token deltas or duplicate upserts.
      // A completion after the user left is new output even though its item seq is unchanged.
      const result = db
        .query(`UPDATE tasks SET last_output_seq = MAX(last_output_seq + 1, ?2),
        last_output_item_seq = ?2, last_output_fingerprint = ?3, read_revision = read_revision + 1
        WHERE id = ?1 AND (last_output_item_seq < ?2 OR
          (last_output_item_seq = ?2 AND last_output_fingerprint != ?3))`)
        .run(taskId, item.seq, Bun.hash(item.text).toString());
      if (result.changes) {
        bus.emit("task.read", { taskId, readState: mustTask(taskId).readState });
      }
    }
    const live = liveOf(taskId);
    if (item.kind === "tool_call") {
      live.toolTitles.set(item.toolCallId, item.title);
      const unfinished = item.status === "pending" || item.status === "in_progress";
      if (unfinished && sessions.isBusy(item.sessionId)) {
        write(taskId, { activity: oneLine(item.title, L.STATUS_TEXT_MAX) });
      }
      return;
    }
    if (item.kind !== "permission" && item.kind !== "question") return;
    if (item.status === "pending") {
      let attention: Attention;
      if (item.kind === "question") {
        attention = questionAttention(item.text);
      } else {
        const tool = oneLine(live.toolTitles.get(item.toolCallId) ?? "", DETAIL_MAX);
        attention = { kind: "permission", detail: tool ? `Allow: ${tool}` : "Allow a tool call?" };
      }
      live.pending.set(item.requestId, attention);
      write(taskId, {
        status: "needs_you",
        attention:
          item.kind === "question" && item.purpose === "delivery_review"
            ? attention
            : firstPending(live),
      });
      return;
    }
    if (!live.pending.delete(item.requestId)) return;
    const next = firstPending(live);
    if (next) write(taskId, { status: "needs_you", attention: next });
    else if (sessions.isBusy(item.sessionId)) write(taskId, { status: "working", attention: null });
    else if (
      item.kind === "question" &&
      item.purpose === "delivery_review" &&
      listTurns(db, item.sessionId).at(-1)?.status === "interrupted"
    ) {
      // Discarding input does not finish the work interrupted by shutdown.
      write(taskId, {
        status: "needs_you",
        attention: {
          kind: "interrupted",
          detail: "The turn was interrupted. Continue when ready.",
        },
        activity: null,
      });
    } else finalize(taskId);
  }

  function onRoom(room: Room & { members: { taskId: string }[] }) {
    for (const member of room.members) {
      const task = getTask(db, member.taskId);
      if (!task || task.archivedAt !== null || task.kind !== "single") continue;
      if (room.paused) {
        // Work in progress and finished work wait for the user's decision about the room. A
        // request, a failure or an interruption says more than the pause does, so it stays.
        // A turn ending in a paused room is handled by `finalize`.
        if (task.status !== "working" && task.status !== "review") continue;
        write(task.id, { status: "needs_you", attention: roomPaused(room) });
      } else if (task.attention?.kind === "room_paused") {
        // Back to what the task is doing now: a turn or a check may still be running.
        const live = lives.get(task.id);
        if (turnBusy(task.id) || live?.run || live?.check) {
          write(task.id, { status: "working", attention: null });
        } else {
          write(task.id, { status: "review", attention: null });
        }
      }
    }
  }

  // ─── Boot ──────────────────────────────────────────────────────────────────────────────

  // Questions remain answerable, but work whose last turn was cut short needs Continue.
  const questions = listPendingRequests(db, "question");
  for (const task of listTasks(db, { includeArchived: true })) {
    // A flow card's and an assembly card's status belong to their own services.
    if (task.kind === "flow" || task.kind === "assembly" || task.status === "done") continue;
    const sessionId = getTaskSession(db, task.id)?.id;
    const asked = questions.filter((q) => q.sessionId === sessionId);
    const live = liveOf(task.id);
    for (const q of asked) live.pending.set(q.requestId, questionAttention(q.text));
    const lastTurn = sessionId ? listTurns(db, sessionId).at(-1) : null;
    const delivery = asked.find((item) => item.purpose === "delivery_review");
    if (delivery) {
      write(task.id, {
        status: "needs_you",
        attention: questionAttention(delivery.text),
        activity: null,
      });
    } else if (
      lastTurn?.status === "running" ||
      lastTurn?.status === "interrupted" ||
      task.status === "working" ||
      (task.status === "needs_you" && task.attention?.kind === "permission")
    ) {
      write(task.id, {
        status: "needs_you",
        attention: {
          kind: "interrupted",
          detail: "Vataha stopped while this task was running. Continue when ready.",
        },
        activity: null,
      });
    } else if (asked.length > 0) {
      write(task.id, { status: "needs_you", attention: firstPending(live), activity: null });
    }
  }
  booted = true;

  const unsubscribe = [
    bus.on("turn.updated", ({ turn }) => onTurn(turn)),
    bus.on("item.upsert", ({ item }) => onItem(item)),
    bus.on("item.delta", ({ sessionId }) => {
      const taskId = taskOfSession(sessionId);
      if (taskId) recordActivity(taskId);
    }),
    bus.on("room.updated", ({ room }) => onRoom(room)),
  ];

  // ─── The service ───────────────────────────────────────────────────────────────────────

  function pickAgent(explicit: string | undefined, project: Project): string {
    if (explicit !== undefined) {
      if (!getAgent(db, explicit)) throw notFound("No such agent.");
      return explicit;
    }
    // Section 19: the project's default agent, by name; a name no agent has is passed over.
    const agents = listAgents(db);
    const named = settingsFor(project).defaultAgent;
    const byName = named
      ? agents.find((agent) => nameIdentity(agent.name) === nameIdentity(named))
      : null;
    if (byName) return byName.id;
    const last = db
      .query<{ agent_id: string }, []>(
        "SELECT agent_id FROM tasks WHERE agent_id IS NOT NULL ORDER BY created_at DESC, rowid DESC LIMIT 1",
      )
      .get();
    if (last) return last.agent_id;
    const fallback = getSetting(db, "defaultAgentId");
    if (typeof fallback === "string" && getAgent(db, fallback)) return fallback;
    if (agents.length === 1 && agents[0]) return agents[0].id;
    throw badRequest(
      agents.length === 0 ? "Create an agent first." : "Choose an agent for the task.",
    );
  }

  async function resolveIsolation(project: Project, input: CreateTaskInput) {
    if (!existsSync(project.path)) {
      throw conflict(`The project folder ${project.path} no longer exists.`);
    }
    const repo = await repoOf(project.path);
    const isolation = input.isolation ?? (repo ? "worktree" : "none");
    if (isolation === "none") {
      if (input.baseRef !== undefined) throw badRequest("A base ref needs worktree isolation.");
      if (input.existingBranch !== undefined)
        throw badRequest("An existing branch needs worktree isolation.");
      return { isolation, baseRef: null, baseSha: null };
    }
    if (!repo) {
      throw badRequest(
        `${project.name} is not a git repository, so the task cannot get its own worktree. Use isolation "none".`,
      );
    }
    if (input.existingBranch && input.baseRef) {
      throw badRequest("Choose a base branch or an existing branch, not both.");
    }
    if (input.existingBranch) {
      if (!isSafeBranchName(input.existingBranch)) throw badRequest("Choose a valid local branch.");
      if ((await listWorktrees(repo.root)).some((w) => w.branch === input.existingBranch)) {
        throw conflict("This branch is already checked out. Release its worktree first.");
      }
    }
    const baseRef = input.existingBranch
      ? `refs/heads/${input.existingBranch}`
      : (input.baseRef ?? "HEAD");
    const baseSha = await resolveCommit(repo.root, baseRef);
    if (!baseSha) {
      throw badRequest(
        baseRef === "HEAD"
          ? `${project.name} has no commits yet. Commit once, then create the task.`
          : `"${baseRef}" is not a branch, tag or commit in ${project.name}.`,
      );
    }
    return { isolation, baseRef, baseSha };
  }

  async function linkedProjects(input: CreateTaskInput, project: Project) {
    const ids = input.additionalProjectIds ?? [];
    if (!ids.length) return [];
    if (ids.length >= MAX_LINKED_PROJECTS || new Set([project.id, ...ids]).size !== ids.length + 1)
      throw badRequest(`Choose up to ${MAX_LINKED_PROJECTS} different projects.`);
    if (
      input.parentTaskId ||
      input.roomId ||
      (input.kind && input.kind !== "single") ||
      input.isolation === "none" ||
      input.issueImportId ||
      input.importedChat ||
      input.existingBranch ||
      input.baseRef ||
      input.issueNumber
    )
      throw badRequest(
        "Linked projects need separate copies on their default branches and one shared prompt.",
      );
    const roots = new Set([pathKey(await commonGitDirectory(project.path))]);
    const linked = [];
    for (const id of ids) {
      const other = getProject(db, id);
      if (!other) throw notFound("A linked project was removed. Choose the projects again.");
      const revision = getProjectRevision(db, id);
      const workspace = await resolveIsolation(other, {
        ...input,
        projectId: id,
        isolation: "worktree",
      });
      const key = pathKey(await commonGitDirectory(other.path));
      if (roots.has(key))
        throw badRequest("Choose different Git repositories for linked projects.");
      roots.add(key);
      linked.push({ projectId: id, revision, workspace });
    }
    return linked;
  }

  async function deliver(taskId: string, input: PromptInput): Promise<void> {
    refuseIfLifecycleBusy(taskId);
    const task = mustTask(taskId);
    if (task.archivedAt !== null) throw conflict("The task is archived.");
    if (liveOf(taskId).run) throw conflict("The task is still starting. Try again in a moment.");
    const overBudget = budgetReached(task);
    if (overBudget) throw budgetRefusal(overBudget);
    const session = getTaskSession(db, taskId);
    // A takeover whose first prompt did not get through left a session that has not run.
    const reached = session !== null && prompted(session.id);
    const takeover = takeoverSession(task);
    if (!session || (!reached && takeover === null)) {
      throw conflict(
        task.status === "todo"
          ? "Start the task first."
          : "The task has not reached its agent yet. Continue it first.",
      );
    }
    assertWriterFree(task);
    // Another agent's session ran: the new agent starts afresh with the task's prompt.
    const live = liveOf(taskId);
    const controller = takeover ? new AbortController() : null;
    if (controller) live.run = controller;
    try {
      if (takeover) {
        await promptTakeover(task, takeover, input, controller?.signal);
      } else {
        await sessions.prompt(session.id, input);
      }
    } catch (error) {
      if (error instanceof HttpError && error.status === 409) throw error;
      throw agentFailed("The message did not reach the agent", error);
    } finally {
      if (controller && live.run === controller) live.run = null;
    }
  }

  /**
   * Stops the start steps, the check command and the engine child, and waits until none of
   * them can still touch the workspace (a worktree being created, a command running in it).
   * History stays.
   */
  /** Aborts the start steps; stopped before the prompt reached the agent, the task is todo. */
  function abortStart(taskId: string, live: Live): void {
    if (!live.run) return;
    live.run.abort();
    const session = getTaskSession(db, taskId);
    if (session === null || !prompted(session.id)) {
      write(taskId, { status: "todo", attention: null, activity: null });
    }
  }

  async function halt(taskId: string): Promise<void> {
    clearAutoResume(taskId);
    const live = liveOf(taskId);
    abortStart(taskId, live);
    live.check?.abort();
    live.check = null;
    live.setup?.abort();
    // Aborted work ends within a command's kill grace; a step stuck past that (an engine
    // that never answers a prompt) must not hold delete or archive forever.
    await Promise.race([Promise.all(live.work), Bun.sleep(haltWaitMs)]);
    const session = getTaskSession(db, taskId);
    if (!session) return;
    try {
      await sessions.stop(session.id);
    } catch (error) {
      throw agentFailed("The agent could not be stopped", error);
    }
  }

  /** Whether a task outside `family` names the same branch, so deleting `task` keeps it. */
  function branchHeldElsewhere(task: Task, family: Set<string>): boolean {
    return db
      .query<{ id: string }, [string, string]>(
        "SELECT id FROM tasks WHERE branch = ?1 AND project_id = ?2",
      )
      .all(task.branch ?? "", task.projectId)
      .some((r) => !family.has(r.id));
  }

  /**
   * What removing these tasks' worktrees and branches would destroy: commits only their
   * branches or their worktrees' HEADs hold, every one of their branches excluded at once,
   * and files not committed. A block task that shares its flow card's worktree and a task with
   * isolation "none" have none; a race contender and an assembly part own theirs. The
   * integration worktree of an assembly is Vataha's own, so its files never count.
   */
  async function unsavedWork(
    members: Task[],
    family: Set<string>,
  ): Promise<Omit<UnsavedWork, "error">> {
    const owners = members.filter(
      (task) => task.worktreePath !== null && (task.parentTaskId === null || ownsWorktree(task.id)),
    );
    const first = owners[0];
    const project = first ? getProject(db, first.projectId) : null;
    const repo = project ? ((await repoOf(project.path))?.root ?? null) : null;
    if (!first || repo === null) return { unmergedCommits: [], uncommittedFiles: [] };
    const dropping: string[] = [];
    const tips: string[] = [];
    const uncommitted: string[] = [];
    for (const task of owners) {
      const worktree =
        task.worktreePath && existsSync(task.worktreePath) ? task.worktreePath : null;
      if (
        task.branch !== null &&
        !task.existingBranch &&
        (await branchKeptBecause(repo, task.branch, branchHeldElsewhere(task, family))) === null &&
        (await resolveCommit(repo, `refs/heads/${task.branch}`)) !== null
      ) {
        dropping.push(task.branch);
        tips.push(`refs/heads/${task.branch}`);
      }
      const head = worktree ? await headOf(worktree) : null;
      if (head) tips.push(head);
      if (worktree && task.kind !== "assembly")
        uncommitted.push(...(await uncommittedFiles(worktree)));
    }
    return {
      unmergedCommits: await commitsOnlyIn(repo, tips, dropping),
      uncommittedFiles: uncommitted,
    };
  }

  async function removeWorkspace(task: Task, family: Set<string>): Promise<void> {
    if (task.worktreePath === null) return;
    const project = getProject(db, task.projectId);
    const repo = project ? ((await repoOf(project.path))?.root ?? null) : null;
    try {
      await removeWorktree(repo, task.worktreePath, worktreesDir);
    } catch (error) {
      throw new HttpError(
        500,
        `The worktree could not be removed, so the task was kept: ${messageOf(error)}`,
      );
    }
    if (repo === null || task.branch === null || task.existingBranch) return;
    try {
      const kept = await deleteOwnBranch(repo, task.branch, branchHeldElsewhere(task, family));
      if (kept) console.info(`[tasks] kept branch ${task.branch}: ${kept}`);
    } catch (error) {
      // The worktree is gone and the task is about to be; a leftover branch is only clutter.
      console.warn(`[tasks] could not delete branch ${task.branch}:`, error);
    }
  }

  return {
    async create(input) {
      const { creationKey } = input;
      const requestHash = creationKey
        ? createHash("sha256").update(JSON.stringify(input)).digest("hex")
        : null;
      const previousCreation = () => {
        if (!creationKey) return null;
        const row = db
          .query<{ request_hash: string; task_id: string }, [string]>(
            "SELECT request_hash, task_id FROM task_creation_keys WHERE creation_key=?1",
          )
          .get(creationKey);
        if (!row) return null;
        if (row.request_hash !== requestHash) {
          throw conflict(
            "This request already created a different task. Check the board before starting a new task.",
          );
        }
        return mustTask(row.task_id);
      };
      const existing = previousCreation();
      if (existing) return existing;
      const project = getProject(db, input.projectId);
      if (!project) throw notFound("No such project.");
      const projectRevision = getProjectRevision(db, project.id);
      const kind = input.kind ?? "single";
      if (input.importedChat && (kind !== "single" || input.parentTaskId || input.issueImportId)) {
        throw badRequest("Import a chat into a standalone task.");
      }
      const parent = input.parentTaskId ? getTask(db, input.parentTaskId) : null;
      if (input.parentTaskId && !parent) throw notFound("No such parent task.");
      if (parent && parent.projectId !== project.id) {
        throw badRequest("A block task must use its flow card's project.");
      }
      if (parent) refuseIfLifecycleBusy(parent.id);
      if (input.existingBranch && (parent || kind !== "single")) {
        throw badRequest("Only a standalone task can reuse a branch.");
      }
      if (input.ownWorktreeFrom !== undefined && parent?.isolation !== "worktree") {
        throw badRequest("Only a block task of a flow card with a worktree can have its own.");
      }
      if (input.roomId && !getRoom(db, input.roomId)) throw notFound("No such room.");
      let agentId: string | null;
      if (kind === "flow" || kind === "assembly") {
        agentId = input.agentId ?? null;
        if (agentId && !getAgent(db, agentId)) throw notFound("No such agent.");
      } else {
        agentId = pickAgent(input.agentId, project);
      }

      const recipient = input.importedChat && agentId ? getAgent(db, agentId) : null;
      let workspace: Pick<Task, "isolation" | "baseRef" | "baseSha">;
      if (parent) {
        if (input.isolation !== undefined && input.isolation !== parent.isolation) {
          throw badRequest("A block task uses its flow card's isolation.");
        }
        if (input.baseRef !== undefined)
          throw badRequest("A block task uses its flow card's base.");
        workspace =
          input.ownWorktreeFrom !== undefined
            ? { isolation: "worktree", baseRef: parent.branch, baseSha: input.ownWorktreeFrom }
            : parent;
      } else {
        workspace = await resolveIsolation(project, input);
      }
      if (input.additionalProjectIds?.length && workspace.isolation !== "worktree")
        throw badRequest("Linked projects need Git repositories with a commit.");
      const linked = await linkedProjects(input, project);
      const sameRepoProjects = new Set<string>();
      if (input.existingBranch) {
        const repo = await repoOf(project.path);
        const directory = repo ? pathKey(await commonGitDirectory(repo.root)) : null;
        for (const candidate of listProjects(db)) {
          const other = await repoOf(candidate.path);
          if (other && directory === pathKey(await commonGitDirectory(other.root)))
            sameRepoProjects.add(candidate.id);
        }
      }
      // Git ran in between: what was checked may be gone.
      if (!getProject(db, project.id)) throw notFound("No such project.");
      if (agentId && !getAgent(db, agentId)) throw notFound("No such agent.");

      const importedRow = input.issueImportId
        ? db
            .query<{ data: string }, [string]>("SELECT data FROM issue_imports WHERE id=?1")
            .get(input.issueImportId)
        : null;
      if (input.issueImportId && !importedRow)
        throw conflict("The issue import is missing or was already used. Import the issue again.");
      const imported = importedRow ? issueImportSchema.parse(JSON.parse(importedRow.data)) : null;
      if (imported) {
        if (imported.projectId !== project.id)
          throw badRequest("Import the issue for the selected project.");
        requireRevision(getProjectRevision(db, project.id), imported.projectRevision);
        const remote = await originUrl(project.path);
        const repo = remote ? (await describeRemote(remote)).repo : null;
        const address = issueAddress(imported.url);
        if (
          !repo ||
          repo.owner.toLowerCase() !== address.owner ||
          repo.name.toLowerCase() !== address.name
        )
          throw badRequest("This issue no longer belongs to the project's origin repository.");
        const latest = getProject(db, project.id);
        if (!latest) throw notFound("No such project.");
        requireRevision(getProjectRevision(db, latest.id), imported.projectRevision);
      }
      // Another request can finish while Git resolves the workspace. From this check
      // through the transaction there is no await. The unique key commits with the Task.
      const concurrent = previousCreation();
      if (concurrent) return concurrent;
      const now = Date.now();
      const position =
        db.query<{ p: number }, []>("SELECT COALESCE(MAX(position), 0) + 1 AS p FROM tasks").get()
          ?.p ?? 1;
      const task: Task = {
        id: newId(),
        kind,
        parentTaskId: parent?.id ?? null,
        projectId: project.id,
        agentId,
        title: input.title ?? imported?.title ?? deriveTitle(input.prompt),
        prompt: input.prompt,
        issueUrl: imported?.url ?? null,
        taskType: input.taskType ?? imported?.taskType ?? "task",
        status: "todo",
        attention: null,
        activity: null,
        activityAt: now,
        checks: null,
        position,
        isolation: workspace.isolation,
        baseRef: workspace.baseRef,
        baseSha: workspace.baseSha,
        branch: input.existingBranch ?? null,
        existingBranch: input.existingBranch ?? null,
        issueNumber: imported ? issueAddress(imported.url).number : (input.issueNumber ?? null),
        worktreePath: null,
        roomId: input.roomId ?? null,
        flowBlockId: input.flowBlockId ?? null,
        git: null,
        pullRequest: null,
        usage: null,
        createdAt: now,
        updatedAt: now,
        archivedAt: null,
        readState: { outputSeq: 0, seenSeq: 0, revision: 0 },
        revision: 0,
      };
      const group = [
        task,
        ...linked.map(
          (link, index): Task => ({
            ...task,
            ...link.workspace,
            id: newId(),
            projectId: link.projectId,
            position: position + index + 1,
          }),
        ),
      ];
      if (linked.length) {
        requireRevision(getProjectRevision(db, project.id), projectRevision);
        for (const link of linked) {
          if (!getProject(db, link.projectId))
            throw notFound("A linked project was removed. Choose the projects again.");
          requireRevision(getProjectRevision(db, link.projectId), link.revision);
        }
        for (const member of group)
          member.linkedTaskIds = group
            .filter((other) => other.id !== member.id)
            .map((other) => other.id);
      }
      const snapshotPath = imported ? join(deps.dataDir, "issue-threads", `${task.id}.md`) : null;
      if (imported && snapshotPath) {
        mkdirSync(join(deps.dataDir, "issue-threads"), { recursive: true, mode: 0o700 });
        writeFileSync(snapshotPath, issueSnapshot(imported.thread), { flag: "wx", mode: 0o600 });
        task.prompt = `Resolve the issue described below. Full thread snapshot: ${JSON.stringify(snapshotPath)}\n\n${input.prompt === imported.prompt ? imported.prompt : quoteIssue(input.prompt)}`;
      }
      try {
        transaction(db, () => {
          if (
            input.existingBranch &&
            listTasks(db, { includeArchived: true }).some(
              (other) =>
                sameRepoProjects.has(other.projectId) &&
                (other.branch === input.existingBranch ||
                  other.existingBranch === input.existingBranch),
            )
          )
            throw conflict(
              "Another task already owns this branch. Use that task or choose another branch.",
            );
          for (const member of group) {
            insertRow(db, "tasks", {
              ...taskToRow(member),
              access: input.access ?? "write",
              own_worktree: input.ownWorktreeFrom !== undefined ? 1 : 0,
            });
            appendEvent(member.id, now, statusEvent(null, member));
          }
          if (creationKey && requestHash) {
            db.query(
              "INSERT INTO task_creation_keys(creation_key, request_hash, task_id) VALUES (?1, ?2, ?3)",
            ).run(creationKey, requestHash, task.id);
          }
          if (input.importedChat) {
            const chat = importedChatSchema.parse(input.importedChat);
            if (!recipient) throw badRequest("Choose an agent to receive the imported chat.");
            const previous = db
              .query<{ task_id: string }, [string, string, string]>(
                "SELECT task_id FROM task_chat_imports WHERE project_id=?1 AND source=?2 AND session_id=?3",
              )
              .get(project.id, chat.source, chat.sessionId);
            if (previous)
              throw new HttpError(409, "This chat was already imported into this project.", {
                existingTaskId: previous.task_id,
              });
            db.query(`INSERT INTO task_chat_imports(task_id,project_id,source,session_id,context,agent_id,agent_revision)
              VALUES (?1,?2,?3,?4,?5,?6,?7)`).run(
              task.id,
              project.id,
              chat.source,
              chat.sessionId,
              chat.context,
              recipient.id,
              recipient.revision,
            );
          }
          if (
            imported &&
            db.query("DELETE FROM issue_imports WHERE id=?1").run(imported.id).changes !== 1
          ) {
            throw conflict("This issue import was already used. Import the issue again.");
          }
        });
      } catch (error) {
        if (snapshotPath) rmSync(snapshotPath, { force: true });
        throw error;
      }
      const saved = mustTask(task.id);
      bus.emit("task.updated", { task: saved });
      for (const id of saved.linkedTaskIds ?? []) bus.emit("task.updated", { task: mustTask(id) });
      return saved;
    },

    update(taskId, patch) {
      const task = mustTask(taskId);
      if (task.archivedAt !== null) throw conflict("The task is archived.");
      const changesPrompt = patch.prompt !== undefined && patch.prompt !== task.prompt;
      const changesAgent = patch.agentId !== undefined && patch.agentId !== task.agentId;
      // A task whose agent was deleted may choose another one, between turns.
      if (changesAgent && task.agentId === null && task.status !== "todo") {
        const live = liveOf(taskId);
        if (turnBusy(taskId) || live.run || live.check) {
          throw conflict("The agent cannot change while a turn runs.");
        }
        // The session belongs to the old agent's engine, model and instructions: close it.
        // The next turn opens a fresh one for the new agent.
        const session = getTaskSession(db, taskId);
        if (session && prompted(session.id)) {
          track(
            live,
            sessions.stop(session.id).catch((error: unknown) => {
              console.warn(`[tasks] could not close session ${session.id}:`, error);
            }),
          );
        }
      } else if ((changesPrompt || changesAgent) && task.status !== "todo") {
        throw conflict("The prompt and the agent can change only before the task starts.");
      }
      if (patch.agentId !== undefined && !getAgent(db, patch.agentId)) {
        throw notFound("No such agent.");
      }
      const change: Partial<Task> = {};
      if (patch.title !== undefined) change.title = patch.title;
      if (patch.prompt !== undefined) change.prompt = patch.prompt;
      if (patch.agentId !== undefined) {
        change.agentId = patch.agentId;
        db.query("DELETE FROM task_start_agents WHERE task_id = ?1").run(taskId);
      }
      if (patch.position !== undefined) change.position = patch.position;
      return write(taskId, change);
    },

    refreshLaunch(taskId, input) {
      refuseIfLifecycleBusy(taskId);
      const task = mustTask(taskId);
      if (task.archivedAt !== null) throw conflict("The task is archived.");
      if (task.kind !== "single" || task.parentTaskId !== null) {
        throw conflict("A flow controls the agent for this task.");
      }
      const live = liveOf(taskId);
      if (turnBusy(taskId) || live.run || live.check || live.setup) {
        throw conflict("The agent cannot change while a turn or checks run. Stop the task first.");
      }
      const session = getTaskSession(db, taskId);
      const agent = getAgent(db, input.agentId);
      if (!session || session.id !== input.expectedSessionId || !prompted(session.id)) {
        throw conflict("The task's session changed. Reload to see its launch settings.");
      }
      if (!agent) throw notFound("No such agent.");
      requireRevision(agent.revision, input.expectedRevision);
      return transaction(db, () => {
        db.query(
          `INSERT INTO task_start_agents (task_id, agent, launch_extras, handoff_context)
           VALUES (?1, ?2, ?3, ?4) ON CONFLICT(task_id) DO UPDATE SET
           agent = excluded.agent, launch_extras = excluded.launch_extras,
           handoff_context = excluded.handoff_context`,
        ).run(
          taskId,
          JSON.stringify(agent),
          JSON.stringify(deps.launchExtras?.(agent.id) ?? { args: [], env: {} }),
          input.handoff ?? null,
        );
        clearAutoResume(taskId);
        return write(taskId, { agentId: agent.id, refreshLaunch: true });
      });
    },

    markSeen(taskId, throughSeq, expectedRevision) {
      const current = mustTask(taskId).readState;
      // A delayed read receipt must not undo a later explicit Mark as unread.
      if (current.revision !== expectedRevision) return current;
      const seen = Math.min(throughSeq, current.outputSeq);
      if (seen <= current.seenSeq) return current;
      db.query(`UPDATE tasks SET last_seen_seq = ?2, read_revision = read_revision + 1
        WHERE id = ?1`).run(taskId, seen);
      const readState = mustTask(taskId).readState;
      bus.emit("task.read", { taskId, readState });
      return readState;
    },

    markUnread(taskId, expectedRevision) {
      const readState = transaction(db, () => {
        const current = mustTask(taskId).readState;
        requireRevision(current.revision, expectedRevision);
        if (current.outputSeq === 0) throw conflict("The agent has not written a message yet.");
        if (current.seenSeq < current.outputSeq) return current;
        db.query(`UPDATE tasks SET last_seen_seq = last_output_seq - 1,
          read_revision = read_revision + 1 WHERE id = ?1`).run(taskId);
        return mustTask(taskId).readState;
      });
      bus.emit("task.read", { taskId, readState });
      return readState;
    },

    begin: (taskId, approved) => begin(taskId, "start", approved),
    beginResume: (taskId, options) => begin(taskId, "resume", options),
    // Async, so a refusal arrives as a rejection like every other failure.
    start: async (taskId) => begin(taskId, "start").done,
    resume: async (taskId, options) => begin(taskId, "resume", options).done,

    rearmAutoResumes() {
      for (const task of listTasks(db)) {
        if (task.autoResume?.at !== null && task.autoResume?.at !== undefined) {
          if (!resumeSettings().enabled) clearAutoResume(task.id, "disabled");
          else armAutoResume(task.id);
        }
      }
    },

    cancelAutoResume(taskId, expectedRevision) {
      transaction(db, () => {
        requireRevision(mustTask(taskId).revision, expectedRevision);
        clearAutoResume(taskId, "cancelled");
      });
      return mustTask(taskId);
    },

    releaseSlots(projectId) {
      const ids = projectId ? [projectId] : listProjects(db).map((p) => p.id);
      for (const id of ids) releaseSlots(id);
    },

    send: async (taskId, text, expectedRevision) => {
      const task = mustTask(taskId);
      if (expectedRevision !== undefined) requireRevision(task.revision, expectedRevision);
      if (task.worktreePath && task.status !== "working") {
        const session = getTaskSession(db, taskId);
        if (session) {
          try {
            await verifyTaskWorktree(task, mustProject(task).path, session.cwd);
          } catch (error) {
            throw conflict(messageOf(error));
          }
          requireRevision(mustTask(taskId).revision, task.revision);
        }
      }
      if (userSends.has(taskId)) throw conflict("A message is being sent. Wait for it to finish.");
      const pending = [
        ...listPendingRequests(db, "permission"),
        ...listPendingRequests(db, "question"),
      ].some((item) => getSession(db, item.sessionId)?.taskId === taskId);
      if (pending || task.attention?.kind === "permission" || task.attention?.kind === "question") {
        throw conflict("Answer the pending request first. You can save this message for later.");
      }
      userSends.add(taskId);
      clearAutoResume(taskId);
      try {
        await deliver(taskId, { text, origin: "user" });
        // Queuing can leave status unchanged. A consumed send revision must still advance.
        if (getTask(db, taskId)) write(taskId, {}, { force: true });
      } finally {
        userSends.delete(taskId);
      }
    },

    wake: async (taskId, digest: WakeDigest) => {
      // A finished task is never woken by a room (section 9).
      if (mustTask(taskId).status === "done") throw conflict("The task is done.");
      return deliver(taskId, {
        text: digest.text,
        origin: "wake",
        wakeDepth: digest.depth,
        digest: { roomId: digest.roomId, messageIds: digest.messageIds },
      });
    },

    setStatus(taskId, text) {
      mustTask(taskId);
      if (!turnBusy(taskId)) throw conflict("set_status works only while a turn runs.");
      recordActivity(taskId);
      write(taskId, { activity: oneLine(text, L.STATUS_TEXT_MAX) });
    },

    async stop(taskId) {
      clearAutoResume(taskId, "cancelled");
      mustTask(taskId);
      // A task waiting for a slot stops waiting and stays in To do.
      if (waitingForSlot(taskId)) {
        setSlotRequest(taskId, null);
        write(taskId, { activity: null });
        return;
      }
      const live = liveOf(taskId);
      const session = getTaskSession(db, taskId);
      const running = session !== null && sessions.isBusy(session.id);
      if (!live.run && !live.check && !running) throw conflict("Nothing is running.");
      abortStart(taskId, live);
      if (live.check) {
        live.check.abort();
        live.check = null;
        finalize(taskId);
      }
      if (running && session) {
        try {
          // Stop means stop: the turn ends and queued messages are held until the user
          // writes again, instead of starting the next one.
          await sessions.stop(session.id);
        } catch (error) {
          throw agentFailed("The agent could not be stopped", error);
        }
      }
    },

    markDone(taskId, expectedRevision) {
      const task = mustTask(taskId);
      if (task.archivedAt !== null) throw conflict("The task is archived.");
      const finish = () => {
        refuseIfLifecycleBusy(taskId);
        const current = mustTask(taskId);
        if (expectedRevision !== undefined) requireRevision(current.revision, expectedRevision);
        const live = liveOf(taskId);
        if (current.status === "working" || live.run || live.check || turnBusy(taskId))
          throw conflict("Stop the task before marking it done.");
        clearAutoResume(taskId);
        write(taskId, { status: "done", attention: null, activity: null });
      };
      if (task.kind === "assembly" || isPart(task)) {
        const ready = assembly?.beforeDone(task);
        if (ready) return ready.then(finish);
      }
      finish();
    },

    async archive(taskId) {
      const task = mustTask(taskId);
      refuseIfLifecycleBusy(taskId);
      if (task.archivedAt !== null) return;
      const family = [taskId, ...childIds(taskId)];
      for (const id of family) refuseIfLifecycleBusy(id);
      for (const id of family) archiving.add(id);
      const release: Array<() => void> = [];
      try {
        for (const id of family) {
          const settled = await assembly?.settle(id);
          if (settled) release.push(settled);
        }
        for (const id of family) await halt(id);
        // Archiving changes no status of its own: stopping the work above follows the stop
        // rules (a cancelled turn ends in review, a start stopped early goes back to todo).
        const now = Date.now();
        for (const id of family) {
          setSlotRequest(id, null);
          write(id, { archivedAt: now, activity: null });
        }
        scheduleRelease(task.projectId);
      } finally {
        for (const id of family) archiving.delete(id);
        for (const done of release) done();
      }
    },

    async restore(taskId, expectedRevision) {
      const task = mustTask(taskId);
      refuseIfLifecycleBusy(taskId);
      requireRevision(task.revision, expectedRevision);
      if (task.archivedAt === null) throw conflict("The task is already on the board.");
      if (task.parentTaskId)
        throw conflict("Restore the parent task to bring back this conversation.");
      const family = [taskId, ...childIds(taskId)].map(mustTask);
      for (const member of family) refuseIfLifecycleBusy(member.id);
      for (const member of family) restoring.add(member.id);
      const recreated = new Set<string>();
      try {
        const project = mustProject(task);
        if (!existsSync(project.path)) {
          throw conflict(
            "The project folder is missing. Put it back at its saved location, then try restoring again.",
          );
        }
        await withWorkspaceLock(workspaceKey(task), async () => {
          for (const member of family) {
            if (member.parentTaskId && !ownsWorktree(member.id)) continue;
            if (!member.worktreePath) continue;
            if (!member.branch || !isInside(member.worktreePath, worktreesDir)) {
              throw conflict(
                "The saved worktree cannot be reattached safely. Recover its original folder and branch before restoring.",
              );
            }
            const repo = await repoOf(project.path);
            if (!repo)
              throw conflict(
                "The project is no longer a Git repository. Recover it before restoring this task.",
              );
            // Integration folders stay detached; their branch moves only through landing CAS.
            const integration =
              member.kind === "assembly" ? getAssemblyRecord(db, member.id) : null;
            if (member.kind === "assembly" && !integration)
              throw conflict("The assembly record is missing. Recover it before restoring.");
            if (
              await reattachWorktree(
                repo.root,
                member.worktreePath,
                member.branch,
                integration?.verifiedTip,
              )
            )
              recreated.add(member.id);
          }
        });
        const restored = transaction(db, () => {
          for (const member of family)
            requireRevision(mustTask(member.id).revision, member.revision);
          for (const member of family) {
            db.query(
              "UPDATE tasks SET archived_at = NULL, updated_at = ?2, setup_done = CASE WHEN ?3 THEN 0 ELSE setup_done END WHERE id = ?1",
            ).run(
              member.id,
              Math.max(Date.now(), member.updatedAt + 1),
              recreated.has(member.id) ? 1 : 0,
            );
          }
          return family.map((member) => mustTask(member.id));
        });
        for (const member of restored) bus.emit("task.updated", { task: member });
        return mustTask(taskId);
      } catch (error) {
        // Git recreation survives a refused restore; setup must reflect that folder too.
        const reset = transaction(db, () => {
          const changed: Task[] = [];
          for (const id of recreated) {
            const result = db
              .query("UPDATE tasks SET setup_done = 0 WHERE id = ?1 AND setup_done <> 0")
              .run(id);
            if (result.changes > 0) changed.push(mustTask(id));
          }
          return changed;
        });
        for (const member of reset) bus.emit("task.updated", { task: member });
        if (error instanceof HttpError) throw error;
        throw conflict(
          `The task could not be restored: ${cleanLine(messageOf(error), DETAIL_MAX)}`,
        );
      } finally {
        for (const member of family) restoring.delete(member.id);
      }
    },

    async remove(taskId, options = {}) {
      const task = mustTask(taskId);
      const family = [taskId, ...childIds(taskId)];
      for (const id of family) refuseIfLifecycleBusy(id);
      // Marked first, so no start, message or wake slips in while the delete runs.
      for (const id of family) removing.add(id);
      const release: Array<() => void> = [];
      try {
        // A landing can make a part's work safe to remove. Wait before weighing the family;
        // no turn is stopped by this wait, so a safeguard refusal leaves the tasks running.
        for (const id of family) {
          const settled = await assembly?.settle(id);
          if (settled) release.push(settled);
        }
        // Checked before anything stops, so a refusal changes nothing. A flow card's total
        // includes the contenders that own their worktrees.
        if (!options.force) {
          const unsaved: Omit<UnsavedWork, "error"> = { unmergedCommits: [], uncommittedFiles: [] };
          // Section 22: an assembly's branches hold each other's commits, so the whole family
          // is weighed at once, every family branch excluded.
          const groups =
            task.kind === "assembly"
              ? [family]
              : family.filter((id) => id === taskId || ownsWorktree(id)).map((id) => [id]);
          for (const ids of groups) {
            const members = ids.flatMap((id) => {
              const member = id === taskId ? task : getTask(db, id);
              return member ? [member] : [];
            });
            const work = await unsavedWork(members, new Set(family));
            unsaved.unmergedCommits.push(...work.unmergedCommits);
            unsaved.uncommittedFiles.push(...work.uncommittedFiles);
          }
          if (unsaved.unmergedCommits.length > 0 || unsaved.uncommittedFiles.length > 0) {
            throw new HttpError(
              409,
              "Deleting this task would lose work that is not saved anywhere else. Merge or keep it first, or delete anyway.",
              unsaved,
            );
          }
        }
        for (const id of family) await halt(id);
        // A block task works in its flow card's worktree; only the owner removes it. Read
        // again: a start that was in flight may have just created the worktree. Race
        // contenders own theirs, which go with the family.
        for (const id of family.slice(1)) {
          const child = getTask(db, id);
          if (child && ownsWorktree(id)) await removeWorkspace(child, new Set(family));
        }
        if (task.parentTaskId === null || ownsWorktree(taskId)) {
          await removeWorkspace(mustTask(taskId), new Set(family));
        }
        // A flow card's room is its run's, an assembly's room its parts'; it goes with the card.
        const room =
          task.kind === "flow"
            ? task.roomId
            : task.kind === "assembly"
              ? (task.roomId ??
                db
                  .query<{ room_id: string | null }, [string]>(
                    "SELECT room_id FROM tasks WHERE parent_task_id = ?1 AND room_id IS NOT NULL LIMIT 1",
                  )
                  .get(taskId)?.room_id ??
                null)
              : null;
        const memberRooms = new Set(
          family.map((id) => getTask(db, id)?.roomId).filter((id): id is string => !!id),
        );
        db.query("DELETE FROM tasks WHERE id = ?1").run(taskId);
        for (const id of task.linkedTaskIds ?? []) {
          const sibling = getTask(db, id);
          if (sibling?.linkedTaskIds?.includes(taskId)) {
            const remaining = sibling.linkedTaskIds.filter((other) => other !== taskId);
            write(id, { linkedTaskIds: remaining.length ? remaining : undefined });
          }
        }
        if (room !== null) db.query("DELETE FROM rooms WHERE id = ?1").run(room);
        for (const id of family) {
          const timer = lives.get(id)?.activity?.timer;
          if (timer) clearTimeout(timer);
          lives.delete(id);
          bus.emit("task.removed", { taskId: id });
        }
        for (const roomId of memberRooms) {
          const changed = getRoomWithMembers(db, roomId);
          if (changed) bus.emit("room.updated", { room: changed });
        }
        scheduleRelease(task.projectId);
        if (room !== null) bus.emit("room.removed", { roomId: room });
      } finally {
        for (const id of family) removing.delete(id);
        for (const done of release) done();
      }
    },

    async changes(taskId): Promise<Changes> {
      const task = mustTask(taskId);
      if (task.isolation === "none" || task.baseSha === null) {
        return { comparable: false, headSha: null, baseSha: null, files: [], diff: "" };
      }
      const root = task.worktreePath;
      if (root === null || !existsSync(root)) {
        return { comparable: true, headSha: null, baseSha: task.baseSha, files: [], diff: "" };
      }
      try {
        const headSha = await headOf(root);
        const assembly =
          isPart(task) && task.parentTaskId ? getAssemblyRecord(db, task.parentTaskId) : null;
        const contender = !assembly && ownsWorktree(taskId);
        const parent = contender && task.parentTaskId ? getTask(db, task.parentTaskId) : null;
        let baseSha: string | null = task.baseSha;
        if (assembly) baseSha = await mergeBase(root, "HEAD", assembly.verifiedTip);
        else if (parent?.worktreePath) baseSha = await headOf(parent.worktreePath);
        if (!baseSha)
          throw new HttpError(
            409,
            "The comparison base is gone. Open the task to check its workspace.",
          );
        const changes =
          contender && headSha
            ? await committedChanges(root, baseSha, headSha)
            : await workspaceChanges(root, baseSha);
        return { comparable: true, headSha, baseSha, ...changes };
      } catch (error) {
        throw new HttpError(500, `The changes could not be read: ${messageOf(error)}`);
      }
    },

    sendFromFlow: (taskId, text, origin) => deliver(taskId, { text, origin }),

    async ensureWorkspace(taskId) {
      refuseIfLifecycleBusy(taskId);
      const task = mustTask(taskId);
      const project = mustProject(task);
      const settings = settingsFor(project);
      const workspace = await withWorkspaceLock(workspaceKey(task), () =>
        prepareWorkspace(task, project, settings),
      );
      noticeCardCopies(task, workspace);
      return {
        cwd: workspace.cwd,
        setupNeeded: workspace.setupNeeded && settings.setupCommand !== null,
      };
    },

    async setUpWorkspace(taskId, signal, options = {}) {
      const task = mustTask(taskId);
      // Assembly removal waits for its landing, including this final setup, to finish.
      if (task.kind !== "assembly") refuseIfLifecycleBusy(taskId);
      if (task.kind !== "flow" && task.kind !== "assembly")
        throw badRequest("Only a flow or assembly card runs setup without an agent.");
      const project = mustProject(task);
      // The setup command in force: the approved project file's, else the project's.
      const settings = settingsFor(project);
      const { setupCommand } = settings;
      const live = liveOf(taskId);
      const own = new AbortController();
      live.setup = own;
      const stop = AbortSignal.any([signal, own.signal]);
      // The same setup a task's first prompt runs, once per worktree, holding the same lock.
      const work = withWorkspaceLock(workspaceKey(task), async (): Promise<SetupRun> => {
        if (options.force) setSetupDone(taskId, false);
        const workspace = await prepareWorkspace(task, project, settings);
        noticeCardCopies(task, workspace);
        if (!workspace.setupNeeded || setupCommand === null) return { status: "done" };
        if (stop.aborted) return { status: "stopped" };
        return runSetup(
          taskId,
          cardSession(taskId, workspace.cwd).id,
          setupCommand,
          workspace,
          stop,
        );
      });
      track(live, work);
      try {
        return await work;
      } finally {
        if (live.setup === own) live.setup = null;
      }
    },

    setFlowCard(taskId, change) {
      const task = mustTask(taskId);
      if (task.kind !== "flow") throw badRequest("Only a flow card's status is set by its flow.");
      return write(taskId, change);
    },

    attachAssembly(hooks) {
      assembly = hooks;
    },

    setByAssembly(taskId, change) {
      const task = mustTask(taskId);
      if (task.kind !== "assembly" && !isPart(task)) {
        throw badRequest("Only an assembly and its parts are changed by the assembly.");
      }
      return write(taskId, change);
    },

    sendFromAssembly: (taskId, text) => deliver(taskId, { text, origin: "landing" }),

    isActive(taskId) {
      const live = lives.get(taskId);
      return turnBusy(taskId) || live?.run != null || live?.check != null;
    },

    setGit(taskId, change) {
      const current = mustTask(taskId);
      const before = { git: current.git, pullRequest: current.pullRequest };
      const next = { ...before, ...change };
      if (isDeepStrictEqual(before, next)) return current;
      db.query("UPDATE tasks SET git=?2,pull_request=?3 WHERE id=?1").run(
        taskId,
        next.git === null ? null : JSON.stringify(next.git),
        next.pullRequest === null ? null : JSON.stringify(next.pullRequest),
      );
      bus.emit("task.git.updated", { taskId, ...next });
      return mustTask(taskId);
    },

    async releaseWorkspace(taskId) {
      const task = mustTask(taskId);
      if (task.parentTaskId === null || !ownsWorktree(taskId)) {
        throw badRequest("Only a block task with its own worktree releases it.");
      }
      await halt(taskId);
      await removeWorkspace(mustTask(taskId), new Set([taskId]));
      write(taskId, { worktreePath: null, branch: null, activity: null, git: null });
    },

    async dispose() {
      disposed = true;
      for (const id of resumeTimers.keys()) clearResumeTimer(id);
      for (const off of unsubscribe) off();
      for (const live of lives.values()) {
        if (live.activity?.timer) clearTimeout(live.activity.timer);
        live.run?.abort();
        live.check?.abort();
        live.setup?.abort();
      }
      // A killed command still runs in its folder until it exits, and Windows refuses to
      // remove a folder in use; as in `halt`, a step stuck past the wait does not hold the stop.
      const work = [...lives.values()].flatMap((live) => [...live.work]);
      await Promise.race([Promise.all(work), Bun.sleep(haltWaitMs)]);
    },
  };
}
