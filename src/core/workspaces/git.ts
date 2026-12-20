// Git plumbing for task workspaces (docs/ARCHITECTURE.md, section 7). Every call names its
// repository with -C and runs without the variables that point git at another repository,
// so nothing here can touch a repository other than the one passed in.

import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import type { ChangedFile, Changes, CommitSummary, Task } from "@shared/contracts";
import { isInside, realPath, samePath } from "../platform/paths";
import { OWN_PROCESS_GROUP, resolveExecutable, stopProcessTree } from "../platform/process";

/** Every branch Vataha creates starts with this; only such branches are ever deleted. */
export const BRANCH_PREFIX = "vataha/";

/** How long one git command may run before it is stopped. */
export const GIT_TIMEOUT_MS = 120_000;
// A caller's environment (a git hook, a shell inside a worktree) may carry these; any of them
// would redirect -C to a different repository or index.
const REPO_VARIABLES = [
  "GIT_DIR",
  "GIT_WORK_TREE",
  "GIT_INDEX_FILE",
  "GIT_OBJECT_DIRECTORY",
  "GIT_ALTERNATE_OBJECT_DIRECTORIES",
  "GIT_COMMON_DIR",
  "GIT_NAMESPACE",
];

export interface GitResult {
  exitCode: number;
  stdout: string;
  stderr: string;
  /** git ran past its time limit and was stopped. */
  timedOut?: boolean;
}

export class GitError extends Error {}

/** The core's environment without the variables that point git at another repository. */
export function withoutRepoVariables(): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined && !REPO_VARIABLES.includes(key)) env[key] = value;
  }
  return env;
}

function gitEnv(extra: Record<string, string>): Record<string, string> {
  return { ...withoutRepoVariables(), GIT_TERMINAL_PROMPT: "0", LC_ALL: "C", ...extra };
}

/**
 * Runs git in `dir`. Resolves with the exit code; rejects only when git cannot run at all or
 * `signal` stopped it. An abort stops git and its children and resolves once they are gone;
 * so does running past `timeoutMs`, which resolves with `timedOut`.
 */
export async function git(
  dir: string,
  args: string[],
  env: Record<string, string> = {},
  signal?: AbortSignal,
  timeoutMs = GIT_TIMEOUT_MS,
  onProgress?: (text: string) => void,
): Promise<GitResult> {
  const binary = resolveExecutable("git");
  if (!binary) throw new GitError("Could not find git. Install git and make sure it is on PATH.");
  if (signal?.aborted) throw new GitError(`git ${args[0]} was stopped.`);
  let proc: Bun.Subprocess<"ignore", "pipe", "pipe">;
  try {
    proc = Bun.spawn([binary, "-C", dir, ...args], {
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
      env: gitEnv(env),
      windowsHide: true,
      detached: OWN_PROCESS_GROUP,
    });
  } catch (error) {
    throw new GitError("Could not run git. Install git and make sure it is on PATH.", {
      cause: error,
    });
  }
  let stopping: Promise<void> | null = null;
  const stop = (graceMs: number) => {
    stopping ??= stopProcessTree(proc, graceMs).catch((error: unknown) =>
      console.error(`[git] could not stop git ${args[0]}:`, error),
    );
  };
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    stop(1_000);
  }, timeoutMs);
  const onAbort = () => stop(0);
  signal?.addEventListener("abort", onAbort, { once: true });
  async function stderrText(): Promise<string> {
    if (!onProgress) return new Response(proc.stderr).text();
    const decoder = new TextDecoder();
    let tail = "";
    for await (const chunk of proc.stderr) {
      const text = decoder.decode(chunk, { stream: true });
      tail = (tail + text).slice(-16_000);
      onProgress(text);
    }
    return tail;
  }
  try {
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(proc.stdout).text(),
      stderrText(),
      proc.exited,
    ]);
    if (signal?.aborted) throw new GitError(`git ${args[0]} was stopped.`);
    // Plumbing output is LF everywhere, but a Windows build may still end lines with CRLF.
    return { exitCode, stdout: stdout.replace(/\r\n/g, "\n"), stderr, timedOut };
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", onAbort);
    // Children of git (a hook, a pager) go with it before the caller moves on.
    await stopping;
  }
}

/** Runs git and returns stdout; a non-zero exit throws with git's own message. */
export async function gitOk(
  dir: string,
  args: string[],
  env: Record<string, string> = {},
  signal?: AbortSignal,
): Promise<string> {
  const result = await git(dir, args, env, signal);
  if (result.exitCode !== 0) {
    const reason = result.stderr.trim().split("\n").pop() || `exit code ${result.exitCode}`;
    throw new GitError(`git ${args[0]} failed: ${reason}`);
  }
  return result.stdout;
}

/** The repository holding `path`: its top folder and `path` relative to it ("" or "a/b/"). */
export async function repoOf(path: string): Promise<{ root: string; prefix: string } | null> {
  if (!existsSync(path)) return null;
  const result = await git(path, ["rev-parse", "--show-toplevel", "--show-prefix"]);
  if (result.exitCode !== 0) return null;
  const [root = "", prefix = ""] = result.stdout.split("\n");
  // git prints C:/x on Windows; resolve gives the platform's own separators.
  return root ? { root: resolve(root), prefix } : null;
}

/** Linked worktrees share this directory even though their working roots differ. */
export async function commonGitDirectory(folder: string): Promise<string> {
  return realPath(resolve(folder, (await gitOk(folder, ["rev-parse", "--git-common-dir"])).trim()));
}

/** The commit `ref` names, or null when it names none. */
export async function resolveCommit(repo: string, ref: string): Promise<string | null> {
  if (ref.startsWith("-")) return null;
  const result = await git(repo, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]);
  return result.exitCode === 0 ? result.stdout.trim() : null;
}

export interface WorktreeInfo {
  path: string;
  /** Short branch name; null when detached. */
  branch: string | null;
}

export async function listWorktrees(repo: string): Promise<WorktreeInfo[]> {
  const out = await gitOk(repo, ["worktree", "list", "--porcelain", "-z"]);
  const worktrees: WorktreeInfo[] = [];
  for (const block of out.split("\0\0")) {
    const lines = block.split("\0");
    const path = lines.find((l) => l.startsWith("worktree "))?.slice("worktree ".length);
    if (!path) continue;
    const ref = lines.find((l) => l.startsWith("branch "))?.slice("branch ".length) ?? null;
    worktrees.push({ path, branch: ref?.replace(/^refs\/heads\//, "") ?? null });
  }
  return worktrees;
}

/** A reused worktree can have moved to another branch since the last turn. Never check it out for the user. */
export async function verifyTaskWorktree(
  task: Task,
  projectPath: string,
  cwd: string,
): Promise<void> {
  if (task.isolation !== "worktree" || task.kind !== "single" || !task.worktreePath) return;
  const path = task.worktreePath;
  const [project, checkout] = await Promise.all([repoOf(projectPath), repoOf(cwd)]);
  if (
    !project ||
    !checkout ||
    !samePath(checkout.root, path) ||
    !samePath(cwd, join(path, project.prefix)) ||
    !samePath(await commonGitDirectory(project.root), await commonGitDirectory(checkout.root))
  ) {
    throw new GitError(
      "This task’s working folder changed. Restore the original repository and worktree, then retry.",
    );
  }
  const current = (await listWorktrees(project.root)).find((item) => samePath(item.path, path));
  if (!current || !task.branch || current.branch !== task.branch) {
    const actual = current ? (current.branch ?? "detached HEAD") : "unregistered worktree";
    throw new GitError(
      `Expected branch "${task.branch ?? "unknown"}", found "${actual}". Save your changes and restore the task branch before retrying.`,
    );
  }
}

async function branchExists(repo: string, branch: string): Promise<boolean> {
  const result = await git(repo, ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`]);
  return result.exitCode === 0;
}

/**
 * Makes sure a worktree of `repo` exists at `path`. An existing one is reused exactly as it
 * is — whatever branch the agent left it on — and nothing is ever checked out in it. A
 * missing one is created on `branch` (made from `baseSha` unless it already exists).
 * Returns true when it created the worktree.
 */
export async function ensureWorktree(
  repo: string,
  path: string,
  branch: string,
  baseSha: string,
  detached = false,
): Promise<boolean> {
  const registered = (await listWorktrees(repo)).find((w) => samePath(w.path, path));
  if (registered && existsSync(path)) return false;
  // The folder was deleted by hand: git still lists it and would refuse to add it again.
  if (registered) await gitOk(repo, ["worktree", "remove", "--force", registered.path]);
  if (existsSync(path)) {
    throw new GitError(`${path} exists but is not a worktree of ${repo}. Move it away and retry.`);
  }
  mkdirSync(dirname(path), { recursive: true });
  if (detached) {
    // The integration branch is advanced only by CAS; its folder never checks it out.
    const config = ["-c", `core.hooksPath=${join(path, ".git", "no-hooks")}`];
    if (!(await branchExists(repo, branch)))
      await gitOk(repo, [...config, "branch", branch, baseSha]);
    await gitOk(repo, [...config, "worktree", "add", "--detach", path, baseSha]);
    return true;
  }
  const args = (await branchExists(repo, branch))
    ? ["worktree", "add", path, branch]
    : ["worktree", "add", "-b", branch, path, baseSha];
  await gitOk(repo, args);
  return true;
}

/** Restore only the retained branch: recreating a missing branch would disguise lost work. */
export async function reattachWorktree(
  repo: string,
  path: string,
  branch: string,
  detachedHead?: string,
): Promise<boolean> {
  if (!(await branchExists(repo, branch))) {
    throw new GitError(
      "The task's branch is gone. Recover that branch before restoring the task; its conversation is still available.",
    );
  }
  if (detachedHead && (await resolveCommit(repo, `refs/heads/${branch}`)) !== detachedHead) {
    throw new GitError(
      "The integration branch changed. Recover its verified commit before restoring the assembly.",
    );
  }
  const worktrees = await listWorktrees(repo);
  const registered = worktrees.find((worktree) => samePath(worktree.path, path));
  if (existsSync(path)) {
    const occupied =
      "The saved folder is occupied by other files. Move those files or recover the original folder, then try restoring again.";
    const unowned =
      "The saved folder is no longer this task's worktree. Restore its original folder and branch, then try again.";
    if (!existsSync(join(path, ".git"))) throw new GitError(occupied);
    if (!registered || registered.branch !== (detachedHead ? null : branch))
      throw new GitError(unowned);
    const repositoryDir = await commonGitDirectory(repo);
    let savedCommonDir: string;
    try {
      savedCommonDir = await commonGitDirectory(path);
    } catch (error) {
      throw new GitError(occupied, { cause: error });
    }
    if (!samePath(repositoryDir, savedCommonDir)) {
      throw new GitError(
        "The saved folder belongs to another repository. Restore this task's original worktree, then try again.",
      );
    }
    // A common repository alone also accepts another task's copied .git pointer.
    try {
      const gitDir = (await gitOk(path, ["rev-parse", "--absolute-git-dir"])).trim();
      if (!samePath(dirname(gitDir), join(repositoryDir, "worktrees"))) throw new GitError(unowned);
      const backReference = resolve(gitDir, (await Bun.file(join(gitDir, "gitdir")).text()).trim());
      const head = detachedHead
        ? await headOf(path)
        : (await gitOk(path, ["symbolic-ref", "--quiet", "HEAD"])).trim();
      if (
        basename(backReference) !== ".git" ||
        !samePath(dirname(backReference), path) ||
        head !== (detachedHead ?? `refs/heads/${branch}`)
      )
        throw new GitError(unowned);
    } catch (error) {
      throw new GitError(unowned, { cause: error });
    }
    return false;
  }
  if (worktrees.some((worktree) => worktree.branch === branch && !samePath(worktree.path, path))) {
    throw new GitError(
      "The task's branch is checked out in another folder. Release it there, then try restoring again.",
    );
  }
  if (registered) await gitOk(repo, ["worktree", "remove", registered.path]);
  mkdirSync(dirname(path), { recursive: true });
  // No -b: a branch deleted during validation must fail rather than start from the old base.
  await gitOk(repo, ["worktree", "add", ...(detachedHead ? ["--detach"] : []), path, branch]);
  return true;
}

/**
 * Deletes a worktree folder Vataha owns. `ownedRoot` is the folder every task worktree lives
 * in; anything outside it is refused. `repo` is null when the repository is gone.
 */
export async function removeWorktree(
  repo: string | null,
  path: string,
  ownedRoot: string,
): Promise<void> {
  const target = realPath(path);
  if (!isInside(target, ownedRoot)) {
    throw new GitError(`Refusing to delete ${path}: it is not a Vataha worktree`);
  }
  if (repo !== null && existsSync(repo)) {
    const removed = await git(repo, ["worktree", "remove", "--force", target]);
    if (removed.exitCode === 0) return;
  }
  // git refused (folder already gone, repository moved): the folder is ours either way.
  rmSync(target, { recursive: true, force: true });
  if (repo !== null && existsSync(repo)) await gitOk(repo, ["worktree", "prune"]);
}

/** Branch names a repository treats as its default; none of them is ever deleted. */
export async function defaultBranches(repo: string): Promise<Set<string>> {
  const names = new Set(["main", "master"]);
  const remoteHead = await git(repo, [
    "symbolic-ref",
    "--quiet",
    "--short",
    "refs/remotes/origin/HEAD",
  ]);
  if (remoteHead.exitCode === 0) names.add(remoteHead.stdout.trim().replace(/^origin\//, ""));
  const configured = await git(repo, ["config", "--get", "init.defaultBranch"]);
  if (configured.exitCode === 0 && configured.stdout.trim()) names.add(configured.stdout.trim());
  return names;
}

/**
 * Commits reachable from `tips` that no local branch, remote-tracking branch or tag holds,
 * newest first. `dropping` are branches about to be deleted, so they do not count as holding.
 */
export async function commitsOnlyIn(
  repo: string,
  tips: string[],
  dropping: readonly string[],
): Promise<CommitSummary[]> {
  if (tips.length === 0) return [];
  // For --branches the pattern is the name without refs/heads/ (git rev-parse --help).
  const exclude = dropping.map((branch) => `--exclude=${branch}`);
  const out = await gitOk(repo, [
    "log",
    "--no-decorate",
    "--format=%H%x09%s",
    ...tips,
    "--not",
    ...exclude,
    "--branches",
    "--remotes",
    "--tags",
    "--",
  ]);
  return out
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => {
      const tab = line.indexOf("\t");
      return { sha: line.slice(0, tab), subject: line.slice(tab + 1) };
    });
}

/**
 * Paths in a worktree with changes that are not committed, new files included. Read without
 * the index lock, so an agent's own `git add` or `git commit` never meets it.
 */
export async function uncommittedFiles(worktree: string): Promise<string[]> {
  const out = await gitOk(worktree, ["status", "--porcelain=v1", "-z", "--untracked-files=all"], {
    GIT_OPTIONAL_LOCKS: "0",
  });
  const entries = out.split("\0");
  const paths: string[] = [];
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i] ?? "";
    if (entry.length < 4) continue;
    paths.push(entry.slice(3));
    // A rename or copy is followed by the path it came from.
    if (entry[0] === "R" || entry[0] === "C") i++;
  }
  return paths.sort();
}

/** The commit a worktree has checked out, or null when it has none. */
export async function headOf(worktree: string): Promise<string | null> {
  const result = await git(worktree, ["rev-parse", "--verify", "--quiet", "HEAD"]);
  return result.exitCode === 0 ? result.stdout.trim() : null;
}

/** A part's diff starts at its actual shared history with the current verified tip. */
export async function mergeBase(
  repo: string,
  a: string,
  b: string,
  signal?: AbortSignal,
): Promise<string> {
  return (await gitOk(repo, ["merge-base", a, b], {}, signal)).trim();
}

/** Why deleting its task leaves `branch` alone, or null when the branch goes with the task. */
export async function branchKeptBecause(
  repo: string,
  branch: string,
  heldByAnotherTask: boolean,
): Promise<string | null> {
  if (!branch.startsWith(BRANCH_PREFIX)) return "Vataha did not create it";
  if (heldByAnotherTask) return "another task uses it";
  if ((await defaultBranches(repo)).has(branch)) return "it is the repository's default branch";
  return null;
}

/**
 * Deletes a branch Vataha created. Returns null when it was deleted, otherwise why it was
 * kept: it is not ours, another task holds it, it is a default branch, or a worktree has it
 * checked out.
 */
export async function deleteOwnBranch(
  repo: string,
  branch: string,
  heldByAnotherTask: boolean,
): Promise<string | null> {
  const kept = await branchKeptBecause(repo, branch, heldByAnotherTask);
  if (kept) return kept;
  if ((await listWorktrees(repo)).some((w) => w.branch === branch)) {
    return "a worktree has it checked out";
  }
  if (!(await branchExists(repo, branch))) return null;
  await gitOk(repo, ["branch", "-D", branch]);
  return null;
}

export async function listBranches(
  repo: string,
): Promise<{ branches: string[]; current: string | null }> {
  const out = await gitOk(repo, ["for-each-ref", "--format=%(refname:short)", "refs/heads"]);
  const head = await git(repo, ["symbolic-ref", "--quiet", "--short", "HEAD"]);
  return {
    branches: out.split("\n").filter((b) => b !== ""),
    current: head.exitCode === 0 ? head.stdout.trim() : null,
  };
}

const STATUS: Record<string, ChangedFile["status"]> = { A: "added", D: "deleted", R: "renamed" };

type Diff = (...format: string[]) => Promise<string>;

/**
 * Runs `read` with a diff of everything that differs between `baseSha` and the worktree at
 * `root`: committed, staged, unstaged and untracked (not ignored) files. A copy of the
 * worktree's index takes the untracked files, so the agent's own index is never touched.
 */
async function withWorkspaceDiff<T>(
  root: string,
  baseSha: string,
  read: (diff: Diff) => Promise<T>,
): Promise<T> {
  const indexPath = (await gitOk(root, ["rev-parse", "--git-path", "index"])).trim();
  const realIndex = isAbsolute(indexPath) ? indexPath : join(root, indexPath);
  const tempDir = mkdtempSync(join(tmpdir(), "vataha-index-"));
  try {
    const env = { GIT_INDEX_FILE: join(tempDir, "index") };
    if (existsSync(realIndex)) copyFileSync(realIndex, env.GIT_INDEX_FILE);
    await gitOk(root, ["add", "--all", "--", "."], env);
    return await read((...format) =>
      gitOk(
        root,
        ["diff", "--cached", "-M", "--no-color", "--no-ext-diff", ...format, baseSha, "--"],
        env,
      ),
    );
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
}

/** The Changes view: every changed file with its line counts, and the unified diff. */
export function workspaceChanges(
  root: string,
  baseSha: string,
): Promise<Pick<Changes, "files" | "diff">> {
  return withWorkspaceDiff(root, baseSha, readChanges);
}

/** A race review is a diff between immutable commits, never a moving worktree. */
export function committedChanges(
  root: string,
  baseSha: string,
  headSha: string,
): Promise<Pick<Changes, "files" | "diff">> {
  return readChanges((...format) =>
    gitOk(root, ["diff", "-M", "--no-color", "--no-ext-diff", ...format, baseSha, headSha, "--"]),
  );
}

async function readChanges(diff: Diff): Promise<Pick<Changes, "files" | "diff">> {
  const [nameStatus, numstat, unified] = await Promise.all([
    diff("--name-status", "-z"),
    diff("--numstat", "-z"),
    diff("--src-prefix=a/", "--dst-prefix=b/"),
  ]);
  return { files: parseChanges(nameStatus, numstat), diff: unified };
}

/** Every path the worktree changed against `baseSha`, both sides of a rename, sorted. */
export function changedPaths(root: string, baseSha: string): Promise<string[]> {
  return withWorkspaceDiff(root, baseSha, async (diff) => {
    const files = parseChanges(await diff("--name-status", "-z"), "");
    const paths = files.flatMap((f) => (f.oldPath === null ? [f.path] : [f.oldPath, f.path]));
    return [...new Set(paths)].sort();
  });
}

/**
 * The same names as `changedPaths`, read without writing anything: tracked changes against
 * `baseSha` by `git diff --name-only`, untracked files by `git ls-files --others`. No
 * temporary index, no objects, and no opportunistic index refresh.
 */
export async function changedNames(
  root: string,
  baseSha: string,
  signal?: AbortSignal,
): Promise<string[]> {
  const env = { GIT_OPTIONAL_LOCKS: "0" };
  // allSettled: an aborted read returns only once both processes are gone.
  const outputs = await Promise.allSettled([
    gitOk(root, ["diff", "--name-only", "--no-renames", "-z", baseSha, "--"], env, signal),
    gitOk(root, ["ls-files", "--others", "--exclude-standard", "-z"], env, signal),
  ]);
  const names = outputs.flatMap((output) => {
    if (output.status === "rejected") throw output.reason;
    return output.value.split("\0").filter((name) => name !== "");
  });
  return [...new Set(names)].sort();
}

/**
 * The files a task changed against its base commit (two tasks editing the same files is a
 * conflict in the making). Empty when the task has no worktree to compare. Writes nothing.
 */
export async function taskChangedPaths(
  task: Pick<Task, "isolation" | "baseSha" | "worktreePath"> & { verifiedTip?: string | null },
  signal?: AbortSignal,
): Promise<string[]> {
  if (task.isolation === "none" || task.baseSha === null || task.worktreePath === null) return [];
  if (!existsSync(task.worktreePath)) return [];
  const base = task.verifiedTip
    ? await mergeBase(task.worktreePath, "HEAD", task.verifiedTip, signal)
    : task.baseSha;
  return changedNames(task.worktreePath, base, signal);
}

/** Joins `--name-status -z` and `--numstat -z` output (same diff) into one list. */
export function parseChanges(nameStatus: string, numstat: string): ChangedFile[] {
  const counts = new Map<string, { added: number; removed: number; binary: boolean }>();
  const numTokens = numstat.split("\0");
  for (let i = 0; i < numTokens.length; i++) {
    const token = numTokens[i];
    if (!token) continue;
    const [added = "", removed = "", inline = ""] = token.split("\t", 3);
    let path = inline;
    // A rename has an empty path here, then the old and the new path as their own tokens.
    if (inline === "") {
      path = numTokens[i + 2] ?? "";
      i += 2;
    }
    const binary = added === "-";
    counts.set(path, {
      added: binary ? 0 : Number(added),
      removed: binary ? 0 : Number(removed),
      binary,
    });
  }

  const files: ChangedFile[] = [];
  const tokens = nameStatus.split("\0");
  for (let i = 0; i < tokens.length; i++) {
    const code = tokens[i];
    if (!code) continue;
    const renamed = code.startsWith("R") || code.startsWith("C");
    const oldPath = renamed ? (tokens[i + 1] ?? null) : null;
    const path = tokens[i + (renamed ? 2 : 1)] ?? "";
    i += renamed ? 2 : 1;
    const count = counts.get(path) ?? { added: 0, removed: 0, binary: false };
    files.push({
      path,
      oldPath,
      status: STATUS[code.charAt(0)] ?? "modified",
      ...count,
    });
  }
  return files;
}
