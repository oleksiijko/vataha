import type { LaunchExtras } from "@shared/config";
import type {
  Agent,
  BlockAccess,
  Changes,
  NewTask,
  RefreshTaskLaunch,
  Task,
  TaskKind,
  TaskPatch,
} from "@shared/contracts";

/** What `TaskService.create` accepts: the API body plus fields only the core may set. */
export interface CreateTaskInput extends NewTask {
  /** "single" when omitted; the flow runner creates flow cards. */
  kind?: TaskKind;
  /** Hidden block tasks of a flow point at their flow card. */
  parentTaskId?: string | null;
  roomId?: string | null;
  flowBlockId?: string | null;
  /**
   * "write" when omitted. Only one task with write access may be active in a workspace at a
   * time; flow blocks with `access: "read"` run beside the writer.
   */
  access?: BlockAccess;
  /**
   * A block task with a worktree of its own (a race contender), branched from this commit
   * of its flow card's branch, instead of the flow card's worktree.
   */
  ownWorktreeFrom?: string;
}

/** What the flow runner sets on a flow card; nothing else changes a flow card's status. */
export type FlowCardChange = Pick<Task, "status" | "attention" | "activity">;

/** What the assembly service (section 22) sets on its card and its parts. */
export type AssemblyTaskChange = Partial<
  Pick<Task, "status" | "attention" | "activity" | "branch" | "worktreePath" | "baseSha">
>;

/**
 * Section 22: how the assembly service takes part in a task's life. The task service calls
 * these for parts (tasks whose parent is an assembly card); `isPart` says which those are.
 */
export interface AssemblyHooks {
  isPart(task: Task): boolean;
  /** A local finish reserves the project checkout against tasks without isolation. */
  beforeWrite?(task: Task): void;
  /**
   * A part is about to start for the first time: throws an HttpError to refuse (waiting for
   * dependencies, the base's check failing), otherwise returns the commit its branch is cut from.
   */
  partStarting(task: Task): string;
  /** Runs a part's own check command, learning the untracked paths it leaves behind. */
  aroundPartCheck<T>(task: Task, cwd: string, run: () => Promise<T>): Promise<T>;
  /** A part's completed turn passed its checks, or the project has no check command. */
  partReady(taskId: string): void;
  /** Throws an HttpError when a part or card cannot be marked done. */
  beforeDone(task: Task): void | Promise<void>;
  /** Resolves once no landing of the task runs (before delete or archive). */
  settle(taskId: string): Promise<() => void>;
}

/** What the git service (section 21) sets on a task; it changes nothing else. */
export type GitChange = Partial<Pick<Task, "git" | "pullRequest">>;

/** How a setup command ended: `reason` is one line, `report` the notice with the output tail. */
export type SetupRun =
  | { status: "done" | "stopped" }
  | { status: "failed"; reason: string; report: string };

/** A batch of room messages for one member, already fenced as information (section 9). */
export interface WakeDigest {
  roomId: string;
  text: string;
  messageIds: number[];
  /** Wake depth of the turn this digest starts: max(depth of its messages) + 1. */
  depth: number;
}

/**
 * Owns tasks, their workspaces (section 7) and their status. Status is derived here and
 * only here, from session events on the bus (see SessionManager) and from `room.updated`
 * (a paused room sets its member tasks to `needs_you` with attention `room_paused`).
 * Task changes emit `task.updated` (or `task.removed`); live git display uses `task.git.updated`.
 */
export interface TaskService {
  /**
   * Validates the project and agent, resolves `baseRef` to a sha in a git repository
   * (a bad ref throws), and stores the task as `todo`. Nothing runs yet.
   */
  create(input: CreateTaskInput): Promise<Task>;
  update(taskId: string, patch: TaskPatch): Task;
  /** Between turns, explicitly opt into the live Agent's settings for a fresh session. */
  refreshLaunch(taskId: string, input: RefreshTaskLaunch): Task;
  markSeen(taskId: string, throughSeq: number, expectedRevision: number): Task["readState"];
  markUnread(taskId: string, expectedRevision: number): Task["readState"];
  /** Prepares the workspace, runs the setup command once, creates the session and sends the prompt. */
  start(taskId: string): Promise<void>;
  /** A follow-up from the user; queued while a turn runs. */
  send(taskId: string, text: string, expectedRevision?: number): Promise<void>;
  /** Delivers a room digest: a new turn when idle, otherwise queued (section 9). */
  wake(taskId: string, digest: WakeDigest): Promise<void>;
  /**
   * After an interrupted or failed turn: loads the engine session again and carries on.
   * Past the project's token budget (section 19) it needs a raised budget or
   * `overrideBudget`, which gives the task a fresh budget from its current usage.
   */
  resume(taskId: string, options?: { overrideBudget?: boolean }): Promise<void>;
  /** The `set_status` MCP tool: one live line on the card until the turn ends. */
  setStatus(taskId: string, text: string): void;
  /** Cancels the running turn and any running setup or check command. */
  stop(taskId: string): Promise<void>;
  markDone(taskId: string, expectedRevision?: number): void | Promise<void>;
  /** Stops the session and hides the task; the worktree stays until `remove`. */
  archive(taskId: string): Promise<void>;
  /** Reattaches retained workspaces before making an archived task visible again. */
  restore(taskId: string, expectedRevision: number): Promise<Task>;
  /** Stops the session, deletes the worktree and the branch Vataha created, then the task. */
  /**
   * Deletes the task, its block tasks, its worktree and its branch. Without `force` it
   * refuses with 409 and the details of `UnsavedWork` when that would lose commits or files.
   */
  remove(taskId: string, options?: { force?: boolean }): Promise<void>;

  // ─── For the flow runner (section 10) ───────────────────────────────────────────────────

  /** A prompt from the flow runner to one of its block tasks: a reminder, or a debate's next round. */
  sendFromFlow(taskId: string, text: string, origin: "flow" | "reminder"): Promise<void>;
  /**
   * Creates the task's workspace if it has none yet: the folder its agent works in, and
   * whether the project's setup command still has to run there.
   */
  ensureWorkspace(taskId: string): Promise<{ cwd: string; setupNeeded: boolean }>;
  /**
   * Runs the project's setup command in a flow card's workspace if it still needs it, through
   * the code a task's first prompt uses; its report is a notice on the card's chat. Stopped
   * by `signal`, and by deleting or archiving the card.
   */
  setUpWorkspace(
    taskId: string,
    signal: AbortSignal,
    options?: { force?: boolean },
  ): Promise<SetupRun>;
  /** Sets a flow card's status. */
  setFlowCard(taskId: string, change: FlowCardChange): Task;
  /** Saves a task's git status or pull request. */
  setGit(taskId: string, change: GitChange): Task;
  /**
   * Stops a block task that has a worktree of its own and deletes that worktree and its
   * branch. The task and its history stay.
   */
  releaseWorkspace(taskId: string): Promise<void>;
}

/** The task service as `main.ts` builds it: the interface plus what its routes need. */
export interface TaskRuntime extends TaskService {
  rearmAutoResumes(): void;
  cancelAutoResume(taskId: string, expectedRevision: number): Task;
  /**
   * Validates synchronously (throws HttpError), marks the task `working` and returns it, then
   * prepares the workspace and sends the first prompt in `done`. A failure is recorded on the
   * task (`needs_you`, attention `failed`) before `done` rejects; a stop resolves it.
   * Past the project's limit of working tasks (section 19) the task stays `todo` with the
   * activity "Waiting for a free slot", and `done` resolves at once.
   */
  begin(
    taskId: string,
    approved?: { agent: Agent; extras?: LaunchExtras },
  ): { task: Task; done: Promise<void> };
  /** The same for `resume`: a never-prompted task runs the start steps again. */
  beginResume(
    taskId: string,
    options?: { overrideBudget?: boolean },
  ): { task: Task; done: Promise<void> };
  /**
   * Section 19: starts tasks waiting for a free slot, first come first served, while the
   * project's limit allows. Every project when none is named; `main.ts` calls it once the
   * core listens, so waiting tasks start after a restart.
   */
  releaseSlots(projectId?: string): void;
  /** GET /api/tasks/:id/changes. */
  changes(taskId: string): Promise<Changes>;
  /** Section 22: the assembly service joins in; called once, before tasks run. */
  attachAssembly(hooks: AssemblyHooks): void;
  /** Section 22: what only the assembly service sets on its card and parts. */
  setByAssembly(taskId: string, change: AssemblyTaskChange): Task;
  /** Section 22: a conflict, a failed combined check or a commit request for a part. */
  sendFromAssembly(taskId: string, text: string): Promise<void>;
  /** Whether a start, a turn, a queued prompt or a check of the task is in flight. */
  isActive(taskId: string): boolean;
  /** Stops listening to the bus, kills running setup and check commands and waits for them. */
  dispose(): Promise<void>;
}
