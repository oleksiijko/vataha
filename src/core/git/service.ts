// Commit, push and pull requests from a task, and a git status that follows reality
// (docs/ARCHITECTURE.md, section 21). Local state is read from git when a turn ends, after an
// action and on request; an open pull request's state is read from GitHub while a window of
// the app is open, backing off on errors and rate limits.

import { existsSync } from "node:fs";
import type { GitHubAuth, NewPullRequest, PullRequest, Task, TaskStatus } from "@shared/contracts";
import * as L from "@shared/limits";
import { pullRequestDraft } from "@shared/pull-request";
import type { Bus } from "../bus";
import type { Db } from "../db/db";
import { getProject, getSetting, getTask, listTasks } from "../db/rows";
import { messageOf } from "../engines/detect";
import { HttpError } from "../http/server";
import { resolveExecutable } from "../platform/process";
import type { TaskService } from "../tasks/types";
import { defaultBranches, repoOf } from "../workspaces/git";
import {
  type BranchStatus,
  gitStateOf,
  originUrl,
  PushError,
  pushBranch,
  readBranch,
} from "./branch";
import {
  GITHUB_API_URL,
  type GitHub,
  GitHubError,
  type GitHubRepo,
  ghToken,
  gitHub,
} from "./github";
import { describeRemote, type SshHostname, sshHostname } from "./remote";

/** The one text the Commit action adds; it goes through the ordinary send path. */
export const COMMIT_INSTRUCTION =
  "Commit all of your changes on the current branch now, with a clear commit message that follows this repository's conventions (see its recent history). Do not push.";

/** The saved GitHub token's settings key; not one of /api/settings's keys, so never returned. */
const TOKEN_KEY = "github.token";
const RATE_LIMIT_MAX_PAUSE_MS = 60 * 60_000;

export interface GitServiceDeps {
  db: Db;
  bus: Bus;
  tasks: Pick<TaskService, "setGit" | "send">;
  /** VATAHA_GITHUB_API_URL; null is github.com, where the GitHub CLI's token is used first. */
  githubApiUrl: string | null;
  /** Whether a window of the app is open: pull requests are polled only then. */
  appOpen: () => boolean;
  pollIntervalMs?: number;
  ghToken?: () => Promise<string | null>;
  sshHostname?: SshHostname;
  now?: () => number;
}

export interface GitService {
  /** Reads the task's git status now, and its open pull request's state from GitHub. */
  refresh(taskId: string): Promise<Task>;
  /** Asks the task's agent to commit (queued while a turn runs). */
  commit(taskId: string): Promise<Task>;
  push(taskId: string): Promise<Task>;
  /** Pushes when origin lacks commits, then opens a pull request into the default branch. */
  openPullRequest(taskId: string, input: NewPullRequest): Promise<Task>;
  auth(): Promise<GitHubAuth>;
  saveToken(token: string): Promise<GitHubAuth>;
  forgetToken(): void;
  /** One pass over the open pull requests; the timer runs it while the app is open. */
  poll(): Promise<void>;
  dispose(): void;
}

const conflict = (message: string) => new HttpError(409, message);
const upstream = (error: unknown) =>
  new HttpError(502, error instanceof Error ? error.message : String(error));

interface Workspace {
  task: Task;
  branch: string;
  /** The worktree, or the repository when the worktree is gone. */
  dir: string;
  repo: string;
  worktree: string | null;
}

export function createGitService(deps: GitServiceDeps): GitService {
  const { db, bus, tasks } = deps;
  const apiUrl = deps.githubApiUrl ?? GITHUB_API_URL;
  const now = deps.now ?? Date.now;
  const interval = deps.pollIntervalMs ?? L.PULL_REQUEST_POLL_MS;
  const readGhToken = deps.ghToken ?? ghToken;
  const resolveAlias = deps.sshHostname ?? sshHostname;
  // gh's token belongs to github.com: another API (the test seam) only gets a saved one.
  const ghAllowed = deps.githubApiUrl === null;

  const locks = new Map<string, Promise<void>>();
  const acting = new Set<string>();
  const etags = new Map<string, string>();
  const backoff = new Map<string, { failures: number; nextAt: number }>();
  const statuses = new Map<string, TaskStatus>();
  const queue: string[] = [];
  const rereads = new Set<string>();
  let draining = false;
  let polling = false;
  let pausedUntil = 0;
  let disposed = false;

  /** Runs `fn` alone for one task: a poll never interleaves with a push or a pull request. */
  async function locked<T>(taskId: string, fn: () => Promise<T>): Promise<T> {
    const previous = locks.get(taskId) ?? Promise.resolve();
    let release = () => {};
    const tail = previous.then(() => new Promise<void>((resolve) => (release = resolve)));
    locks.set(taskId, tail);
    await previous;
    try {
      return await fn();
    } finally {
      release();
      if (locks.get(taskId) === tail) locks.delete(taskId);
    }
  }

  function mustTask(taskId: string): Task {
    const task = getTask(db, taskId);
    if (!task) throw new HttpError(404, "No such task.");
    return task;
  }

  // ─── Tokens ────────────────────────────────────────────────────────────────────────────

  const savedToken = (): string | null => {
    const value = getSetting(db, TOKEN_KEY);
    return typeof value === "string" ? value : null;
  };

  async function token(): Promise<string | null> {
    return (ghAllowed ? await readGhToken() : null) ?? savedToken();
  }

  async function auth(): Promise<GitHubAuth> {
    const saved = savedToken() !== null;
    const fromGh = ghAllowed && (await readGhToken()) !== null;
    return {
      source: fromGh ? "gh" : saved ? "saved" : null,
      saved,
      ghInstalled: resolveExecutable("gh") !== null,
    };
  }

  async function mustToken(): Promise<GitHub> {
    const found = await token();
    if (!found) {
      throw conflict("No GitHub token. Sign in with `gh auth login`, or save a token in Settings.");
    }
    return gitHub(apiUrl, found);
  }

  // ─── Reading state ─────────────────────────────────────────────────────────────────────

  /** The task's branch and where to run git; null when there is nothing to read. */
  async function workspaceOf(task: Task): Promise<Workspace | null> {
    if (task.branch === null) return null;
    const project = getProject(db, task.projectId);
    const repo = project ? ((await repoOf(project.path))?.root ?? null) : null;
    if (repo === null) return null;
    const worktree =
      task.worktreePath !== null && existsSync(task.worktreePath) ? task.worktreePath : null;
    return { task, branch: task.branch, dir: worktree ?? repo, repo, worktree };
  }

  function refuseWithoutBranch(task: Task): void {
    if (task.branch !== null) return;
    throw conflict(
      task.isolation === "none"
        ? "This task works in the project folder, not on a branch of its own. Commit and push there yourself."
        : "The task has no branch yet. Start it first.",
    );
  }

  async function mustWorkspace(task: Task): Promise<Workspace> {
    refuseWithoutBranch(task);
    const workspace = await workspaceOf(task);
    if (workspace === null) throw conflict("The task's project is no longer a git repository.");
    return workspace;
  }

  async function remoteOf(dir: string) {
    const url = await originUrl(dir);
    return url === null ? null : await describeRemote(url, resolveAlias);
  }

  /** Saves what git says now, with the derived state taken against the stored pull request. */
  function save(
    taskId: string,
    status: BranchStatus | null,
    remote: Awaited<ReturnType<typeof remoteOf>>,
    pullRequest?: PullRequest,
  ): Task | null {
    // The core stopped while git ran: the database is closed.
    if (disposed) return null;
    const current = getTask(db, taskId);
    if (!current) return null;
    const pr = pullRequest ?? current.pullRequest;
    const git =
      status === null
        ? null
        : {
            state: gitStateOf(status, pr?.state ?? null),
            ...status,
            remote: remote && { host: remote.host, provider: remote.provider },
          };
    return tasks.setGit(taskId, { git, ...(pullRequest ? { pullRequest } : {}) });
  }

  /** Reads local state and saves it; returns the task as saved (null when it is gone). */
  async function readLocal(taskId: string, pullRequest?: PullRequest): Promise<Task | null> {
    if (disposed) return null;
    const task = getTask(db, taskId);
    if (!task) return null;
    const workspace = await workspaceOf(task);
    if (workspace === null) return save(taskId, null, null, pullRequest);
    const status = await readBranch(
      workspace.dir,
      workspace.branch,
      workspace.worktree,
      task.baseSha,
    );
    return save(taskId, status, await remoteOf(workspace.dir), pullRequest);
  }

  function repoOfPull(pr: PullRequest): GitHubRepo {
    const [owner = "", name = ""] = pr.repo.split("/");
    return { owner, name };
  }

  /** Reads an open pull request's state; saves and re-reads local state when it changed. */
  async function checkPull(taskId: string, api: GitHub): Promise<void> {
    const pr = getTask(db, taskId)?.pullRequest;
    if (pr?.state !== "open") return;
    const answer = await api.getPull(repoOfPull(pr), pr.number, etags.get(taskId) ?? null);
    if (answer === null || disposed) return;
    if (answer.pull.state !== pr.state) {
      await readLocal(taskId, { ...pr, state: answer.pull.state });
    }
    // Only once the answer is saved: a 304 must never hide a change that was not.
    if (answer.etag) etags.set(taskId, answer.etag);
  }

  // ─── Background reads ──────────────────────────────────────────────────────────────────

  function schedule(taskId: string): void {
    if (disposed || queue.includes(taskId)) return;
    queue.push(taskId);
    if (!draining) void drain();
  }

  /** One task at a time, so a boot with many tasks never runs git in parallel. */
  async function drain(): Promise<void> {
    draining = true;
    try {
      for (let taskId = queue.shift(); taskId && !disposed; taskId = queue.shift()) {
        const id = taskId;
        try {
          await locked(id, () => readLocal(id));
          rereads.delete(id);
        } catch (error) {
          // The task or its worktree went away while git read it: that is news, not a failure.
          // Without the worktree the branch is read once more, from the repository.
          const task = disposed ? null : getTask(db, id);
          const vanished = task?.worktreePath && !existsSync(task.worktreePath);
          if (vanished && !rereads.has(id)) {
            rereads.add(id);
            schedule(id);
          } else if (task) {
            console.warn(`[git] could not read the git status of task ${id}:`, messageOf(error));
          }
        }
      }
    } finally {
      draining = false;
    }
  }

  const unsubscribe = [
    // A turn that ended may have committed: read the branch again.
    bus.on("task.updated", ({ task }) => {
      const before = statuses.get(task.id);
      statuses.set(task.id, task.status);
      if (before === "working" && task.status !== "working" && task.branch !== null) {
        schedule(task.id);
      }
    }),
    bus.on("task.removed", ({ taskId }) => {
      statuses.delete(taskId);
      rereads.delete(taskId);
      etags.delete(taskId);
      backoff.delete(taskId);
    }),
  ];

  for (const task of listTasks(db)) {
    statuses.set(task.id, task.status);
    if (task.branch !== null) schedule(task.id);
  }

  /** Tasks on the board with an open pull request; one cheap query, every minute. */
  const withOpenPull = () =>
    db
      .query<{ id: string }, []>(
        "SELECT id FROM tasks WHERE archived_at IS NULL AND json_extract(pull_request, '$.state') = 'open'",
      )
      .all()
      .map((row) => row.id);

  async function poll(): Promise<void> {
    if (now() < pausedUntil) return;
    const open = withOpenPull();
    if (open.length === 0) return;
    const found = await token();
    for (const taskId of open) {
      const wait = backoff.get(taskId);
      if (disposed || now() < pausedUntil) return;
      if (wait && now() < wait.nextAt) continue;
      try {
        if (!found) throw new GitHubError("No GitHub token to read the pull request with.");
        const api = gitHub(apiUrl, found);
        await locked(taskId, () => checkPull(taskId, api));
        backoff.delete(taskId);
      } catch (error) {
        if (error instanceof GitHubError && error.retryAt !== null) {
          // GitHub's limits reset within the hour; a wilder answer is not believed.
          pausedUntil = Math.min(error.retryAt, now() + RATE_LIMIT_MAX_PAUSE_MS);
          console.warn(`[git] ${error.message}`);
          return;
        }
        const failures = (wait?.failures ?? 0) + 1;
        const delay = Math.min(interval * 2 ** failures, L.PULL_REQUEST_POLL_MAX_MS);
        backoff.set(taskId, { failures, nextAt: now() + delay });
        console.warn(`[git] could not read the pull request of task ${taskId}:`, messageOf(error));
      }
    }
  }

  const timer = setInterval(() => {
    if (disposed || polling || !deps.appOpen()) return;
    polling = true;
    poll()
      .catch((error: unknown) =>
        console.warn("[git] polling pull requests failed:", messageOf(error)),
      )
      .finally(() => {
        polling = false;
      });
  }, interval);

  // ─── Actions ───────────────────────────────────────────────────────────────────────────

  /** One action per task at a time; a second click gets a sentence, not a second push. */
  async function act(taskId: string, fn: () => Promise<Task>): Promise<Task> {
    if (disposed) throw new HttpError(503, "Vataha is stopping. Try again once it runs.");
    mustTask(taskId);
    if (acting.has(taskId))
      throw conflict("A push or pull request is already running for this task.");
    acting.add(taskId);
    try {
      return await locked(taskId, fn);
    } finally {
      acting.delete(taskId);
    }
  }

  /**
   * Pushes the branch when origin lacks commits. `alreadyFine` makes "origin has them all"
   * a success (opening a pull request); for the Push action it is a refusal.
   */
  async function pushIfNeeded(workspace: Workspace, alreadyFine: boolean): Promise<void> {
    const { dir, repo, branch, task } = workspace;
    if ((await originUrl(dir)) === null) {
      throw conflict(
        "This repository has no remote named origin. Add one with `git remote add origin <url>`, then try again.",
      );
    }
    if ((await defaultBranches(repo)).has(branch)) {
      throw conflict(
        `${branch} is the repository's default branch; Vataha pushes only a task's own branch.`,
      );
    }
    const status = await readBranch(dir, branch, workspace.worktree, task.baseSha);
    if (status === null) throw conflict(`The branch ${branch} no longer exists.`);
    const nothing = `Nothing to push: origin already has every commit on ${branch}.`;
    if (!status.pushed && status.unpushed === 0) {
      throw conflict(`Nothing to push: ${branch} has no commits yet. Commit first.`);
    }
    if (status.unpushed === 0) {
      if (alreadyFine) return;
      throw conflict(nothing);
    }
    let result: "pushed" | "up_to_date";
    try {
      result = await pushBranch(dir, branch);
    } catch (error) {
      if (error instanceof PushError) throw upstream(error);
      throw error;
    }
    if (result === "up_to_date" && !alreadyFine) throw conflict(nothing);
  }

  async function savedOrGone(taskId: string, read: Promise<Task | null>): Promise<Task> {
    return (await read) ?? mustTask(taskId);
  }

  return {
    refresh(taskId) {
      mustTask(taskId);
      return locked(taskId, async () => {
        const task = await savedOrGone(taskId, readLocal(taskId));
        if (task.pullRequest?.state !== "open") return task;
        try {
          await checkPull(taskId, await mustToken());
        } catch (error) {
          throw error instanceof GitHubError ? upstream(error) : error;
        }
        return mustTask(taskId);
      });
    },

    async commit(taskId) {
      refuseWithoutBranch(mustTask(taskId));
      await tasks.send(taskId, COMMIT_INSTRUCTION);
      return mustTask(taskId);
    },

    push(taskId) {
      return act(taskId, async () => {
        const workspace = await mustWorkspace(mustTask(taskId));
        await pushIfNeeded(workspace, false);
        return savedOrGone(taskId, readLocal(taskId));
      });
    },

    openPullRequest(taskId, input) {
      return act(taskId, async () => {
        const task = mustTask(taskId);
        const workspace = await mustWorkspace(task);
        if (task.pullRequest?.state === "open") {
          throw conflict(`The task already has pull request #${task.pullRequest.number}.`);
        }
        const url = await originUrl(workspace.dir);
        const remote = url === null ? null : await describeRemote(url, resolveAlias);
        if (remote === null) {
          throw conflict(
            "This repository has no remote named origin. Add one with `git remote add origin <url>`, then try again.",
          );
        }
        if (remote.provider !== "github" || remote.repo === null) {
          throw conflict(
            remote.host === null
              ? "origin is not on a host Vataha knows, so it cannot open a pull request there."
              : `Pull requests for ${remote.host} come later.`,
          );
        }
        const repo = remote.repo;
        const api = await mustToken();
        let pushed = false;
        try {
          const base = await api.defaultBranch(repo);
          if (base === workspace.branch) {
            throw conflict(
              `${base} is the repository's default branch; open a pull request from a task's own branch.`,
            );
          }
          await pushIfNeeded(workspace, true);
          pushed = true;
          const draft = pullRequestDraft(task);
          const fields = {
            title: input.title ?? draft.title,
            body: input.body ?? draft.body,
            head: workspace.branch,
            base,
          };
          let pull: Awaited<ReturnType<GitHub["createPull"]>>;
          try {
            pull = await api.createPull(repo, fields);
          } catch (error) {
            // One already exists for this branch (opened by hand, or by the agent): adopt it.
            const existing =
              error instanceof GitHubError && error.status === 422
                ? await api.openPullFrom(repo, workspace.branch)
                : null;
            if (existing === null) throw error;
            pull = existing;
          }
          etags.delete(taskId);
          backoff.delete(taskId);
          const pullRequest: PullRequest = {
            provider: "github",
            number: pull.number,
            url: pull.url,
            repo: `${repo.owner}/${repo.name}`,
            base: pull.base,
            state: pull.state,
          };
          return savedOrGone(taskId, readLocal(taskId, pullRequest));
        } catch (error) {
          // The branch went to origin even though GitHub refused the pull request: show it.
          if (pushed) {
            await readLocal(taskId).catch((readError: unknown) =>
              console.warn(
                `[git] could not read the git status of task ${taskId}:`,
                messageOf(readError),
              ),
            );
          }
          throw error instanceof GitHubError ? upstream(error) : error;
        }
      });
    },

    auth,

    saveToken(value) {
      db.query(
        "INSERT INTO settings (key, value) VALUES (?1, ?2) ON CONFLICT (key) DO UPDATE SET value = excluded.value",
      ).run(TOKEN_KEY, JSON.stringify(value));
      // A new token may read what the old one could not.
      backoff.clear();
      pausedUntil = 0;
      return auth();
    },

    forgetToken() {
      db.query("DELETE FROM settings WHERE key = ?1").run(TOKEN_KEY);
    },

    poll,

    dispose() {
      disposed = true;
      clearInterval(timer);
      queue.length = 0;
      for (const off of unsubscribe) off();
    },
  };
}
