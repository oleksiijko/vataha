// Commit, push and pull requests from a task, and a git status that follows reality
// (docs/ARCHITECTURE.md, section 21). Local state is read from git when a turn ends, after an
// action and on request; an open pull request's state is read from its host while a window of
// the app is open, backing off on errors and rate limits.

import { existsSync } from "node:fs";
import type {
  GitHubAuth,
  GitProvider,
  GitRefresh,
  NewPullRequest,
  PullRequest,
  PullRequestDraft,
  Task,
  TaskStatus,
} from "@shared/contracts";
import { HOSTING_TARGET_CHANGED } from "@shared/git-hosting";
import { newId } from "@shared/ids";
import { type IssueImport, issueAddress, issueTaskType, quoteIssue } from "@shared/issue";
import * as L from "@shared/limits";
import type { PostedReply, PullFeedback, PullReply } from "@shared/pull-feedback";
import { codeSpan, forcePushCommand, pullRequestDraft } from "@shared/pull-request";
import type { Bus } from "../bus";
import type { Db } from "../db/db";
import { requireRevision } from "../db/revision";
import {
  getAgent,
  getProject,
  getProjectRevision,
  getSession,
  getSetting,
  getTask,
  listTasks,
} from "../db/rows";
import { messageOf } from "../engines/detect";
import { HttpError } from "../http/server";
import { resolveExecutable } from "../platform/process";
import type { TaskService } from "../tasks/types";
import { defaultBranches, git, repoOf } from "../workspaces/git";
import {
  type BranchStatus,
  gitStateOf,
  operationInProgress,
  originUrl,
  PushError,
  pushBranch,
  readBranch,
  unpushedPaths,
} from "./branch";
import { hostingConnections } from "./connections";
import {
  GITHUB_API_URL,
  type GitHub,
  GitHubError,
  type GitHubRepo,
  ghToken,
  gitHub,
} from "./github";
import { type HostingApi, hostingApi } from "./providers";
import { describeRemote, type SshHostname, sshHostname } from "./remote";

/** The text the Commit action sends; it goes through the ordinary send path. */
export const COMMIT_INSTRUCTION =
  "Commit all of your changes on the current branch now, with a clear commit message that follows this repository's conventions (see its recent history). Make new commits; never amend or rebase commits that were already pushed. Do not push.";

/** The instruction, naming the files copied in for setup when there are any. */
export function commitInstruction(copied: readonly string[]): string {
  return copied.length === 0
    ? COMMIT_INSTRUCTION
    : `${COMMIT_INSTRUCTION} Never commit these files, copied in for setup: ${copied.join(", ")}.`;
}

/** The saved GitHub token's settings key; not one of /api/settings's keys, so never returned. */
const TOKEN_KEY = "github.token";
const RATE_LIMIT_MAX_PAUSE_MS = 60 * 60_000;

export interface GitServiceDeps {
  db: Db;
  bus: Bus;
  tasks: Pick<TaskService, "setGit" | "send">;
  /** Whether an engine sends its requests to be decided (ACP); false for command-line ones. */
  followsRules?: (engineId: string) => boolean;
  /** VATAHA_GITHUB_API_URL; null is github.com, where the GitHub CLI's token is used first. */
  githubApiUrl: string | null;
  /** Whether a window of the app is open: pull requests are polled only then. */
  appOpen: () => boolean;
  pollIntervalMs?: number;
  ghToken?: () => Promise<string | null>;
  sshHostname?: SshHostname;
  hostingRequest?: (url: string, init: RequestInit) => Promise<Response>;
  now?: () => number;
}

export interface GitService {
  importIssue(projectId: string, url: string, expectedRevision: number): Promise<IssueImport>;
  /**
   * Reads the task's git status now, and its pull request from GitHub. When only GitHub
   * could not be read, the local state is saved and answered with the reason.
   */
  refresh(taskId: string): Promise<GitRefresh>;
  /** Asks the task's agent to commit (queued while a turn runs). */
  commit(taskId: string): Promise<Task>;
  push(taskId: string): Promise<Task>;
  /** What the pull request dialog starts from: title, body and the base to merge into. */
  draft(taskId: string): Promise<PullRequestDraft>;
  feedback(taskId: string, signal: AbortSignal): Promise<PullFeedback>;
  reply(taskId: string, input: PullReply, signal: AbortSignal): Promise<PostedReply>;
  /** Pushes when origin lacks commits, then opens a pull request into `input.base`. */
  openPullRequest(taskId: string, input: NewPullRequest): Promise<Task>;
  auth(): Promise<GitHubAuth>;
  credentialsChanged(): void;
  saveToken(token: string, expectedRevision: number): Promise<GitHubAuth>;
  forgetToken(expectedRevision: number): void;
  /** One pass over the open pull requests; the timer runs it while the app is open. */
  poll(): Promise<void>;
  dispose(): Promise<void>;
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
  /** Files copyFiles placed, from the repository's top. */
  copied: Set<string>;
}

const NO_ORIGIN =
  "This repository has no remote named origin. Add one with `git remote add origin <url>`, then try again.";

export function createGitService(deps: GitServiceDeps): GitService {
  const { db, bus, tasks } = deps;
  const connections = hostingConnections(db);
  const describe = (url: string) =>
    describeRemote(url, resolveAlias, (host) => connections.secret(host)?.provider ?? null);
  const apiUrl = deps.githubApiUrl ?? GITHUB_API_URL;
  const now = deps.now ?? Date.now;
  const interval = deps.pollIntervalMs ?? L.PULL_REQUEST_POLL_MS;
  const readGhToken = deps.ghToken ?? ghToken;
  const resolveAlias = deps.sshHostname ?? sshHostname;
  // gh's token belongs to github.com: another API (the test seam) only gets a saved one.
  const ghAllowed = deps.githubApiUrl === null;
  const followsRules = deps.followsRules ?? (() => true);

  const locks = new Map<string, Promise<void>>();
  const acting = new Set<string>();
  const etags = new Map<string, string>();
  const backoff = new Map<string, { failures: number; nextAt: number }>();
  const statuses = new Map<string, TaskStatus>();
  const queue: string[] = [];
  const rereads = new Set<string>();
  let draining = false;
  let polling = false;
  const pausedUntil = new Map<string, number>();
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
      revision: connections.secret("github.com")?.revision ?? 0,
      source: fromGh ? "gh" : saved ? "saved" : null,
      saved,
      ghInstalled: resolveExecutable("gh") !== null,
    };
  }

  async function mustToken() {
    const found = await token();
    if (!found) {
      throw conflict("No GitHub token. Sign in with `gh auth login`, or save a token in Settings.");
    }
    return gitHub(apiUrl, found);
  }

  async function providerApi(
    provider: GitProvider,
    host: string,
    anonymous = false,
  ): Promise<HostingApi> {
    if (provider === "github")
      return anonymous ? gitHub(apiUrl, (await token()) ?? "") : mustToken();
    const credential = connections.secret(host);
    if (!credential?.token && !anonymous)
      throw conflict(
        `${host}: save a token in Settings → Git hosting. ${provider === "gitlab" ? "Merge requests require api scope." : "Pull requests require read:repository:bitbucket, read:pullrequest:bitbucket and write:pullrequest:bitbucket."}`,
      );
    return hostingApi(provider, host, credential, deps.hostingRequest);
  }

  // ─── Reading state ─────────────────────────────────────────────────────────────────────

  function copiedFiles(taskId: string): string[] {
    const raw = db
      .query<{ copied_files: string | null }, [string]>(
        "SELECT copied_files FROM tasks WHERE id = ?1",
      )
      .get(taskId)?.copied_files;
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.filter((p): p is string => typeof p === "string") : [];
  }

  /** The task's branch and where to run git; null when there is nothing to read. */
  async function workspaceOf(task: Task): Promise<Workspace | null> {
    if (task.branch === null) return null;
    const project = getProject(db, task.projectId);
    const repo = project ? ((await repoOf(project.path))?.root ?? null) : null;
    if (repo === null) return null;
    const worktree =
      task.worktreePath !== null && existsSync(task.worktreePath) ? task.worktreePath : null;
    return {
      task,
      branch: task.branch,
      dir: worktree ?? repo,
      repo,
      worktree,
      copied: new Set(copiedFiles(task.id)),
    };
  }

  function refuseWithoutBranch(task: Task): void {
    if (task.branch !== null) return;
    throw conflict(
      task.isolation === "none"
        ? "This task works in the project folder, not on a branch of its own. Commit and push there yourself."
        : "The task has no branch yet. Start it first.",
    );
  }

  /** An archived task is done with: nothing of it goes to origin or GitHub any more. */
  function refuseArchived(task: Task): void {
    if (task.archivedAt !== null) throw conflict("The task is archived.");
  }

  /** An agent that cannot write files cannot commit: say so instead of sending the request. */
  function refuseReadOnlyAgent(task: Task): void {
    const access = db
      .query<{ access: string }, [string]>("SELECT access FROM tasks WHERE id = ?1")
      .get(task.id)?.access;
    if (access === "read") {
      throw conflict(
        "This task only reads: its agent may not change files. Commit yourself in the worktree.",
      );
    }
    // The task's session keeps the autonomy it was launched with; the agent's applies to a new one.
    const session = db
      .query<{ engine_id: string; autonomy: string }, [string]>(
        "SELECT engine_id, autonomy FROM sessions WHERE task_id = ?1 ORDER BY created_at DESC, rowid DESC LIMIT 1",
      )
      .get(task.id);
    const agent = task.agentId ? getAgent(db, task.agentId) : null;
    const engineId = session?.engine_id ?? agent?.engineId;
    const autonomy = session?.autonomy ?? agent?.autonomy;
    if (autonomy === "workspace") {
      throw conflict(
        "Edit workspace leaves changes for review. Commit them in the task's worktree.",
      );
    }
    if (engineId && !followsRules(engineId) && autonomy === "ask") {
      throw conflict(
        "This agent runs read-only under Ask first. Commit yourself, or switch it to Work freely.",
      );
    }
  }

  async function mustWorkspace(task: Task): Promise<Workspace> {
    refuseWithoutBranch(task);
    const workspace = await workspaceOf(task);
    if (workspace === null) throw conflict("The task's project is no longer a git repository.");
    return workspace;
  }

  async function remoteOf(dir: string) {
    const url = await originUrl(dir);
    return url === null ? null : await describe(url);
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
      workspace.copied,
    );
    return save(taskId, status, await remoteOf(workspace.dir), pullRequest);
  }

  function repoOfPull(pr: PullRequest): GitHubRepo {
    const parts = pr.repo.split("/");
    return { owner: parts.slice(0, -1).join("/"), name: parts.at(-1) ?? "" };
  }

  /** Reads the task's pull request; saves it, and local state, when anything shown changed. */
  async function checkPull(taskId: string): Promise<void> {
    const pr = getTask(db, taskId)?.pullRequest;
    if (!pr) return;
    const api = await providerApi(pr.provider, pr.host ?? new URL(pr.url).host);
    const answer = await api.getPull(repoOfPull(pr), pr.number, etags.get(taskId) ?? null);
    if (answer === null || disposed) return;
    const { state, base, url, title } = answer.pull;
    if (state !== pr.state || base !== pr.base || url !== pr.url || title !== pr.title) {
      await readLocal(taskId, { ...pr, state, base, url, title });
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
    bus.on("turn.updated", ({ turn }) => {
      if (turn.status === "running") return;
      const session = getSession(db, turn.sessionId);
      if (session?.taskId) schedule(session.taskId);
    }),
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
    const open = withOpenPull();
    if (open.length === 0) return;
    for (const taskId of open) {
      const wait = backoff.get(taskId);
      if (disposed) return;
      const pull = getTask(db, taskId)?.pullRequest;
      if (!pull) continue;
      const host = pull.host ?? new URL(pull.url).host;
      if (now() < (pausedUntil.get(host) ?? 0)) continue;
      if (wait && now() < wait.nextAt) continue;
      try {
        await locked(taskId, () => checkPull(taskId));
        backoff.delete(taskId);
      } catch (error) {
        if (error instanceof GitHubError && error.retryAt !== null) {
          // GitHub's limits reset within the hour; a wilder answer is not believed.
          pausedUntil.set(host, Math.min(error.retryAt, now() + RATE_LIMIT_MAX_PAUSE_MS));
          console.warn(`[git] ${error.message}`);
          continue;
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
  async function act<T>(taskId: string, fn: () => Promise<T>): Promise<T> {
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
    const { dir, repo, branch, task, worktree, copied } = workspace;
    const url = await originUrl(dir);
    if (url === null) throw conflict(NO_ORIGIN);
    if ((await defaultBranches(repo)).has(branch)) {
      throw conflict(
        `${branch} is the repository's default branch; Vataha pushes only a task's own branch.`,
      );
    }
    const operation = worktree === null ? null : await operationInProgress(worktree);
    if (operation !== null) {
      throw conflict(
        `A ${operation} is in progress in the worktree. Finish it or abort it, then try again.`,
      );
    }
    const status = await readBranch(dir, branch, worktree, task.baseSha, copied);
    if (status === null) throw conflict(`The branch ${branch} no longer exists.`);
    if (status.behind > 0) {
      const where = (await describe(url)).provider === "github" ? "GitHub" : "origin";
      const command = forcePushCommand(branch);
      throw new HttpError(
        409,
        `The branch on ${where} has commits this branch no longer has (its history was rewritten after a push). Vataha never force-pushes. Ask the agent to bring them back, or replace them yourself: ${codeSpan(command)}.`,
        { command },
      );
    }
    const nothing = `Nothing to push: origin already has every commit on ${branch}.`;
    if (!status.pushed && status.unpushed === 0) {
      throw conflict(`Nothing to push: ${branch} has no commits yet. Commit first.`);
    }
    if (status.unpushed === 0) {
      if (alreadyFine) return;
      throw conflict(nothing);
    }
    const leaked = (await unpushedPaths(dir, branch, task.baseSha)).filter((p) => copied.has(p));
    if (leaked.length > 0) {
      const names = leaked.map((p) => `\`${p}\``).join(", ");
      throw conflict(
        leaked.length === 1
          ? `The commits include ${names}, a file copied in for setup. Remove it from the commits before pushing.`
          : `The commits include ${names}, files copied in for setup. Remove them from the commits before pushing.`,
      );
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

  /** Refuse unsupported remotes before obtaining credentials or pushing. */
  async function mustHostingRemote(workspace: Workspace) {
    const url = await originUrl(workspace.dir);
    if (url === null) throw conflict(NO_ORIGIN);
    const remote = await describe(url);
    if (remote.provider === null || remote.repo === null || remote.host === null) {
      throw conflict(
        remote.host === null
          ? "origin is not on a host Vataha knows, so it cannot open a pull request there."
          : `No Git hosting provider is configured for ${remote.host}. If this host runs GitLab, add it in Settings → Git hosting.`,
      );
    }
    return { ...remote, provider: remote.provider, host: remote.host, repo: remote.repo };
  }

  /** The task's base when it names a branch here: `develop`, or `origin/develop`. */
  async function baseBranchName(dir: string, baseRef: string | null): Promise<string | null> {
    if (baseRef === null || baseRef === "HEAD" || baseRef.startsWith("-")) return null;
    const result = await git(dir, ["rev-parse", "--symbolic-full-name", baseRef]);
    const full = result.exitCode === 0 ? result.stdout.trim() : "";
    if (full.startsWith("refs/heads/")) return full.slice("refs/heads/".length);
    if (full.startsWith("refs/remotes/origin/") && !full.endsWith("/HEAD")) {
      return full.slice("refs/remotes/origin/".length);
    }
    return null;
  }

  /**
   * Where a new pull request merges by default: the task's base branch when GitHub has it,
   * else the repository's default branch. Refuses a task whose branch is the default one.
   */
  async function defaultBase(
    api: HostingApi,
    repo: GitHubRepo,
    workspace: Workspace,
    source: GitHubRepo = repo,
  ): Promise<string> {
    const main = await api.defaultBranch(repo);
    if (main === workspace.branch && source.owner === repo.owner && source.name === repo.name) {
      throw conflict(
        `${main} is the repository's default branch; open a pull request from a task's own branch.`,
      );
    }
    const named = await baseBranchName(workspace.dir, workspace.task.baseRef);
    if (named === null || named === workspace.branch || named === main) return main;
    return (await api.branchExists(repo, named)) ? named : main;
  }

  async function savedOrGone(taskId: string, read: Promise<Task | null>): Promise<Task> {
    return (await read) ?? mustTask(taskId);
  }

  function linkedPull(taskId: string, expectedRevision?: number) {
    const task = mustTask(taskId);
    if (expectedRevision !== undefined) requireRevision(task.revision, expectedRevision);
    refuseArchived(task);
    const pr = task.pullRequest;
    if (pr?.provider !== "github" || (pr.host ?? new URL(pr.url).host) !== "github.com") {
      throw conflict("Open a GitHub pull request from this task first.");
    }
    return pr;
  }

  async function withFeedback<T>(
    taskId: string,
    run: (api: GitHub, pr: PullRequest) => Promise<T>,
  ): Promise<T> {
    const pr = linkedPull(taskId);
    if (now() < (pausedUntil.get("github.com") ?? 0)) {
      throw conflict("GitHub's rate limit was reached. Wait for the reset before refreshing.");
    }
    try {
      return await run(await mustToken(), pr);
    } catch (error) {
      if (error instanceof HttpError) throw error;
      if (error instanceof GitHubError) {
        if (error.retryAt !== null)
          pausedUntil.set("github.com", Math.min(error.retryAt, now() + RATE_LIMIT_MAX_PAUSE_MS));
        throw upstream(error);
      }
      throw new HttpError(502, "GitHub feedback could not be loaded. Refresh to try again.");
    }
  }

  return {
    refresh(taskId) {
      mustTask(taskId);
      return locked(taskId, async () => {
        const task = await savedOrGone(taskId, readLocal(taskId));
        if (task.pullRequest === null) return { ...task, github: null };
        try {
          await checkPull(taskId);
        } catch (error) {
          // The local half is saved: answer it, with why GitHub could not be read.
          if (error instanceof GitHubError || error instanceof HttpError) {
            return { ...mustTask(taskId), github: error.message };
          }
          throw error;
        }
        return { ...mustTask(taskId), github: null };
      });
    },

    async commit(taskId) {
      const task = mustTask(taskId);
      refuseWithoutBranch(task);
      refuseReadOnlyAgent(task);
      await tasks.send(taskId, commitInstruction(copiedFiles(taskId)));
      return mustTask(taskId);
    },

    push(taskId) {
      return act(taskId, async () => {
        const task = mustTask(taskId);
        refuseArchived(task);
        const workspace = await mustWorkspace(task);
        await pushIfNeeded(workspace, false);
        return savedOrGone(taskId, readLocal(taskId));
      });
    },

    async importIssue(projectId, url, expectedRevision) {
      const project = getProject(db, projectId);
      if (!project) throw new HttpError(404, "No such project.");
      requireRevision(getProjectRevision(db, project.id), expectedRevision);
      const address = issueAddress(url);
      const remote = await originUrl(project.path);
      const origin = remote ? await describe(remote) : null;
      const repo = origin?.repo;
      if (
        !repo ||
        !origin?.provider ||
        origin.host !== address.host ||
        repo.owner.toLowerCase() !== address.owner.toLowerCase() ||
        repo.name.toLowerCase() !== address.name.toLowerCase()
      ) {
        throw new HttpError(400, "This issue does not belong to the project's origin repository.");
      }
      try {
        const thread = await (await providerApi(origin.provider, address.host, true)).issueThread(
          repo,
          address.number,
        );
        if (thread.issue.html_url !== address.url)
          throw new HttpError(
            400,
            "The issue moved to another repository. Update the project and try again.",
          );
        const latest = getProject(db, projectId);
        if (!latest) throw new HttpError(404, "No such project.");
        requireRevision(getProjectRevision(db, latest.id), expectedRevision);
        const imported: IssueImport = {
          id: newId(),
          projectId,
          projectRevision: expectedRevision,
          url: address.url,
          title: thread.issue.title.slice(0, L.TITLE_MAX),
          prompt: `Resolve this issue. Read the full thread snapshot before making changes.\n\n${quoteIssue(`${thread.issue.title}\n\n${(thread.issue.body ?? "").slice(0, 16_000)}`)}`,
          taskType: issueTaskType(thread.issue.labels),
          thread,
        };
        db.query("INSERT INTO issue_imports (id, project_id, data) VALUES (?1, ?2, ?3)").run(
          imported.id,
          projectId,
          JSON.stringify(imported),
        );
        return imported;
      } catch (error) {
        if (error instanceof HttpError) throw error;
        throw upstream(error);
      }
    },

    async feedback(taskId, signal) {
      return withFeedback(taskId, async (api, pr) => {
        const snapshot = await api.feedback(repoOfPull(pr), pr.number, signal);
        const current = linkedPull(taskId);
        if (current.url !== pr.url || current.repo !== pr.repo || current.number !== pr.number) {
          throw conflict("The linked pull request changed. Open feedback again.");
        }
        return snapshot;
      });
    },

    async reply(taskId, input, signal) {
      return act(taskId, () =>
        withFeedback(taskId, async (api, pr) => {
          const checkTarget = () => {
            const current = linkedPull(taskId, input.expectedRevision);
            if (
              current.url !== pr.url ||
              current.repo !== input.repo ||
              current.number !== input.number
            ) {
              throw conflict("The linked pull request changed. Open feedback again.");
            }
            if (signal.aborted)
              throw conflict("The request was cancelled. Check the thread before retrying.");
          };
          checkTarget();
          const repo = repoOfPull(pr);
          const snapshot = await api.feedback(repo, pr.number, signal, "inline");
          const root = snapshot.entries.find(
            (entry) => entry.id === input.commentId && !entry.replyTo,
          );
          if (snapshot.warnings.length)
            throw conflict(
              "GitHub could not show the entire thread. Check it on GitHub before replying.",
            );
          if (snapshot.headSha !== input.headSha || root?.threadHash !== input.threadHash) {
            throw conflict(
              "The commit or conversation changed. Refresh feedback and review the thread again.",
            );
          }
          checkTarget();
          return api.reply(repo, pr.number, input.commentId, input.body);
        }),
      );
    },

    async draft(taskId) {
      const task = mustTask(taskId);
      refuseArchived(task);
      const workspace = await mustWorkspace(task);
      const remote = await mustHostingRemote(workspace);
      try {
        const api = await providerApi(remote.provider, remote.host);
        const repo = await api.target(remote.repo);
        const base = await defaultBase(api, repo, workspace, remote.repo);
        return {
          ...pullRequestDraft(task),
          base,
          target: `${remote.host}/${repo.owner}/${repo.name}`,
        };
      } catch (error) {
        throw error instanceof GitHubError ? upstream(error) : error;
      }
    },

    openPullRequest(taskId, input) {
      return act(taskId, async () => {
        const task = mustTask(taskId);
        refuseArchived(task);
        requireRevision(task.revision, input.expectedRevision);
        const workspace = await mustWorkspace(task);
        if (task.pullRequest?.state === "open") {
          throw conflict(`The task already has pull request #${task.pullRequest.number}.`);
        }
        const remote = await mustHostingRemote(workspace);
        let pushed = false;
        try {
          const api = await providerApi(remote.provider, remote.host);
          const repo = await api.target(remote.repo);
          const target = `${remote.host}/${repo.owner}/${repo.name}`;
          if (input.expectedTarget !== undefined && input.expectedTarget !== target)
            throw conflict(HOSTING_TARGET_CHANGED);
          requireRevision(mustTask(taskId).revision, input.expectedRevision);
          const head = workspace.branch;
          const preferred = await defaultBase(api, repo, workspace, remote.repo);
          const base = input.base ?? preferred;
          if (base === head && repo.owner === remote.repo.owner && repo.name === remote.repo.name) {
            throw conflict(`A pull request cannot merge ${head} into itself. Choose another base.`);
          }
          requireRevision(mustTask(taskId).revision, input.expectedRevision);
          await pushIfNeeded(workspace, true);
          pushed = true;
          requireRevision(mustTask(taskId).revision, input.expectedRevision);
          refuseArchived(mustTask(taskId));
          const draft = pullRequestDraft(task);
          const fields = {
            title: input.title ?? draft.title,
            body: input.body ?? draft.body,
            head,
            base,
          };
          let pull: Awaited<ReturnType<HostingApi["createPull"]>>;
          try {
            pull = await api.createPull(repo, fields, remote.repo);
          } catch (error) {
            // One already exists for this branch (opened by hand, or by the agent): adopt it.
            const existing =
              error instanceof GitHubError && [400, 409, 422].includes(error.status ?? 0)
                ? await api.openPullFrom(repo, head, remote.repo)
                : null;
            if (existing === null) throw error;
            pull = existing;
          }
          etags.delete(taskId);
          backoff.delete(taskId);
          const pullRequest: PullRequest = {
            provider: remote.provider,
            host: remote.host,
            number: pull.number,
            url: pull.url,
            repo: `${repo.owner}/${repo.name}`,
            base: pull.base,
            title: pull.title,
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

    credentialsChanged() {
      backoff.clear();
      pausedUntil.clear();
    },

    saveToken(value, expectedRevision) {
      connections.save({
        host: "github.com",
        provider: "github",
        username: "",
        token: value,
        expectedRevision,
      });
      backoff.clear();
      pausedUntil.clear();
      return auth();
    },

    forgetToken(expectedRevision) {
      connections.forget("github.com", expectedRevision);
    },

    poll,

    async dispose() {
      disposed = true;
      clearInterval(timer);
      queue.length = 0;
      for (const off of unsubscribe) off();
      // A background read still holds files in the worktree. Windows cannot remove them
      // until git exits, so shutdown must join the reads before disposing their folders.
      await Promise.all(locks.values());
    },
  };
}
