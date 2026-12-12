// A task's branch as this clone sees it, and pushing it to origin (docs/ARCHITECTURE.md,
// section 21). Nothing here fetches: local state is read cheaply, and only a push talks to
// origin. A push never forces, and sends the branch alone: no tags, no submodules.

import { existsSync } from "node:fs";
import { join } from "node:path";
import type { PullRequestState, TaskGitState } from "@shared/contracts";
import * as L from "@shared/limits";
import { codeSpan, shellWord } from "@shared/pull-request";
import { GIT_TIMEOUT_MS, git, gitOk, resolveCommit, uncommittedFiles } from "../workspaces/git";
import { cleanOutput } from "./clean";

export interface BranchStatus {
  /** Changed or new (not ignored) files in the worktree, files copied in for setup aside. */
  uncommitted: number;
  untracked?: number;
  ahead?: number;
  /** Commits on the branch that no ref of origin has, past the base commit. */
  unpushed: number;
  /** Commits origin's copy of the branch has that the branch lacks: history was rewritten. */
  behind: number;
  /** Whether origin has the branch (its remote-tracking ref exists here). */
  pushed: boolean;
}

/** `origin`'s URL, or null when the repository has no remote of that name. */
export async function originUrl(dir: string): Promise<string | null> {
  const result = await git(dir, ["remote", "get-url", "origin"]);
  const url = result.stdout.trim();
  return result.exitCode === 0 && url !== "" ? url : null;
}

const count = async (dir: string, args: string[]) =>
  Number((await gitOk(dir, ["rev-list", "--count", ...args])).trim());

/** The commits on `tip` that origin has under no name, past `baseSha`: what a push sends. */
const unpushedRange = (tip: string, baseSha: string | null) => [
  tip,
  "--not",
  ...(baseSha ? [baseSha] : []),
  "--remotes=origin",
];

/**
 * Where `branch` stands; null when it no longer exists. `worktree` is null when it was
 * removed (nothing can be uncommitted then); `baseSha` is the task's base commit. `copied`
 * holds the files copied in for setup (paths from the repository's top), never counted.
 */
export async function readBranch(
  dir: string,
  branch: string,
  worktree: string | null,
  baseSha: string | null,
  copied: ReadonlySet<string> = new Set(),
): Promise<BranchStatus | null> {
  const tip = await resolveCommit(dir, `refs/heads/${branch}`);
  if (tip === null) return null;
  const tracked = await resolveCommit(dir, `refs/remotes/origin/${branch}`);
  const changed = worktree === null ? [] : await uncommittedFiles(worktree);
  const untracked =
    worktree === null
      ? []
      : (await gitOk(worktree, ["ls-files", "-z", "--others", "--exclude-standard"]))
          .split("\0")
          .filter((path) => path && !copied.has(path));
  return {
    untracked: untracked.length,
    ahead:
      tracked === null
        ? baseSha === null
          ? 0
          : await count(dir, [`${baseSha}..${tip}`])
        : await count(dir, [`${tracked}..${tip}`]),
    uncommitted: changed.filter((path) => !copied.has(path)).length,
    unpushed: await count(dir, unpushedRange(tip, baseSha)),
    behind: tracked === null ? 0 : await count(dir, [`${tip}..${tracked}`]),
    pushed: tracked !== null,
  };
}

/** The order the contract states: a finished pull request first, then local work. */
export function gitStateOf(
  status: BranchStatus,
  pullRequest: PullRequestState | null,
): TaskGitState {
  if (pullRequest === "merged") return "pr_merged";
  if (pullRequest === "closed") return "pr_closed";
  if (status.behind > 0) return "diverged";
  if (status.uncommitted > 0) return "uncommitted";
  if (status.unpushed > 0) return "committed";
  if (pullRequest === "open") return "pr_open";
  return status.pushed ? "pushed" : "no_changes";
}

/** Every path a commit on the branch and not on origin touched (a later removal included). */
export async function unpushedPaths(
  dir: string,
  branch: string,
  baseSha: string | null,
): Promise<string[]> {
  const tip = await resolveCommit(dir, `refs/heads/${branch}`);
  if (tip === null) return [];
  const out = await gitOk(dir, [
    "log",
    "-z",
    "--format=",
    "--name-only",
    "--no-renames",
    ...unpushedRange(tip, baseSha),
  ]);
  return [...new Set(out.split("\0").map((path) => path.replace(/^\n+/, "")))].filter(Boolean);
}

/** The git operation the worktree is in the middle of, or null. */
export async function operationInProgress(
  worktree: string,
): Promise<"merge" | "rebase" | "cherry-pick" | "revert" | null> {
  const gitDir = (await gitOk(worktree, ["rev-parse", "--absolute-git-dir"])).trim();
  const markers = [
    ["rebase-merge", "rebase"],
    ["rebase-apply", "rebase"],
    ["MERGE_HEAD", "merge"],
    ["CHERRY_PICK_HEAD", "cherry-pick"],
    ["REVERT_HEAD", "revert"],
  ] as const;
  return markers.find(([marker]) => existsSync(join(gitDir, marker)))?.[1] ?? null;
}

/** A push git refused or could not run; the message carries git's words and a next step. */
export class PushError extends Error {}

/**
 * ssh in batch mode, so a passphrase or an unknown host key fails the push instead of
 * waiting for input nobody can give; unless the user chose their own ssh command.
 */
async function pushEnv(dir: string): Promise<Record<string, string>> {
  if (process.env.GIT_SSH_COMMAND || process.env.GIT_SSH) return {};
  const configured = await git(dir, ["config", "--get", "core.sshCommand"]);
  return configured.exitCode === 0 ? {} : { GIT_SSH_COMMAND: "ssh -o BatchMode=yes" };
}

const NEXT_STEPS: [RegExp, (branch: string) => string][] = [
  [
    /\[rejected\]|non-fast-forward|fetch first|updates were rejected/i,
    () =>
      "origin's branch has commits this one lacks. Bring them in (pull or rebase) in the worktree, then push again; Vataha never force-pushes.",
  ],
  [
    /host key verification failed/i,
    () =>
      "ssh does not trust origin's host yet. Connect to it once from a terminal, then push again.",
  ],
  [
    /permission denied \(publickey|could not read (username|password)|authentication failed|terminal prompts disabled|invalid username or password|access denied|\b403\b/i,
    () =>
      "git could not sign in to origin. Check that `git push` works from a terminal in this repository, then try again.",
  ],
  [
    /could not resolve host|network is unreachable|connection timed out|connection refused|operation timed out/i,
    () => "origin could not be reached. Check the network connection and origin's address.",
  ],
  [
    /\[remote rejected\]|pre-receive hook declined|protected branch/i,
    () => "origin refused the branch: see its reason above.",
  ],
  [
    /repository not found|does not appear to be a git repository/i,
    () => "origin's repository was not found, or these credentials cannot see it.",
  ],
];

function explain(output: string, exitCode: number, branch: string): string {
  const shown = cleanOutput(output, L.PUSH_OUTPUT_MAX_LINES, L.PUSH_OUTPUT_MAX_CHARS);
  const next =
    NEXT_STEPS.find(([pattern]) => pattern.test(output))?.[1](branch) ??
    `Run ${codeSpan(`git push -u origin ${shellWord(branch)}`)} in a terminal in the worktree to see more.`;
  return shown
    ? `git push failed:\n${shown}\n\n${next}`
    : `git push failed (exit code ${exitCode}). ${next}`;
}

/**
 * Pushes the branch's tip to origin with the user's own credentials, as `git push -u origin
 * <branch>` would, but sends only that commit: configured push refspecs, `push.followTags`
 * and `push.recurseSubmodules` are overridden. "up_to_date" when origin already had it.
 * Throws PushError when git refused, could not run, or ran past `timeoutMs`.
 */
export async function pushBranch(
  dir: string,
  branch: string,
  timeoutMs = GIT_TIMEOUT_MS,
): Promise<"pushed" | "up_to_date"> {
  const ref = `refs/heads/${branch}`;
  // The commit itself, not the branch name: what origin gets is known exactly.
  const tip = await resolveCommit(dir, ref);
  if (tip === null) throw new PushError(`The branch ${branch} no longer exists.`);
  const args = ["push", "--porcelain", "--no-follow-tags", "--no-recurse-submodules"];
  let result: Awaited<ReturnType<typeof git>>;
  try {
    result = await git(
      dir,
      [...args, "origin", `${tip}:${ref}`],
      await pushEnv(dir),
      undefined,
      timeoutMs,
    );
  } catch (error) {
    throw new PushError(error instanceof Error ? error.message : String(error));
  }
  if (result.timedOut) {
    throw new PushError(
      `git push did not finish within ${Math.round(timeoutMs / 1000)} s and was stopped. Check the network connection, then push again; origin may already have the branch.`,
    );
  }
  if (result.exitCode !== 0) {
    throw new PushError(explain(`${result.stderr}\n${result.stdout}`, result.exitCode, branch));
  }
  await recordPushed(dir, branch, tip);
  // --porcelain: one "<flag>\t<from>:<to>\t<summary>" line per ref; "=" is up to date.
  return /^=\t/m.test(result.stdout) ? "up_to_date" : "pushed";
}

/**
 * What git leaves undone after a push of a commit: origin's copy of the branch here (a
 * single-branch or shallow clone never maps it) and the upstream. Neither is worth failing a
 * push that already happened, so a failure is only logged.
 */
async function recordPushed(dir: string, branch: string, tip: string): Promise<void> {
  const steps = [
    ["update-ref", `refs/remotes/origin/${branch}`, tip],
    ["config", `branch.${branch}.remote`, "origin"],
    ["config", `branch.${branch}.merge`, `refs/heads/${branch}`],
  ];
  for (const step of steps) {
    const result = await git(dir, step);
    if (result.exitCode !== 0) {
      console.warn(`[git] after pushing ${branch}: git ${step[0]} failed: ${result.stderr.trim()}`);
    }
  }
}
