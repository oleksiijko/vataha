// A task's branch as this clone sees it, and pushing it to origin (docs/ARCHITECTURE.md,
// section 21). Nothing here fetches: local state is read cheaply, and only a push talks to
// origin. A push never forces.

import type { PullRequestState, TaskGitState } from "@shared/contracts";
import * as L from "@shared/limits";
import { git, gitOk, resolveCommit, uncommittedFiles } from "../workspaces/git";
import { cleanOutput } from "./clean";

export interface BranchStatus {
  /** Changed or new (not ignored) files in the worktree. */
  uncommitted: number;
  /** Commits origin lacks: past its copy of the branch, or past the base when it has none. */
  unpushed: number;
  /** Whether origin has the branch (its remote-tracking ref exists here). */
  pushed: boolean;
}

/** `origin`'s URL, or null when the repository has no remote of that name. */
export async function originUrl(dir: string): Promise<string | null> {
  const result = await git(dir, ["remote", "get-url", "origin"]);
  const url = result.stdout.trim();
  return result.exitCode === 0 && url !== "" ? url : null;
}

/**
 * Where `branch` stands; null when it no longer exists. `worktree` is null when it was
 * removed (nothing can be uncommitted then); `baseSha` is the task's base commit.
 */
export async function readBranch(
  dir: string,
  branch: string,
  worktree: string | null,
  baseSha: string | null,
): Promise<BranchStatus | null> {
  const tip = await resolveCommit(dir, `refs/heads/${branch}`);
  if (tip === null) return null;
  const tracked = await resolveCommit(dir, `refs/remotes/origin/${branch}`);
  const from = tracked ?? baseSha;
  const unpushed =
    from === null
      ? 0
      : Number((await gitOk(dir, ["rev-list", "--count", `${from}..${tip}`])).trim());
  return {
    uncommitted: worktree === null ? 0 : (await uncommittedFiles(worktree)).length,
    unpushed,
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
  if (status.uncommitted > 0) return "uncommitted";
  if (status.unpushed > 0) return "committed";
  if (pullRequest === "open") return "pr_open";
  return status.pushed ? "pushed" : "no_changes";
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
    `Run \`git push -u origin ${branch}\` in a terminal in the worktree to see more.`;
  return shown
    ? `git push failed:\n${shown}\n\n${next}`
    : `git push failed (exit code ${exitCode}). ${next}`;
}

/**
 * `git push -u origin <branch>` with the user's own credentials. "up_to_date" when origin
 * already had every commit. Throws PushError when git refused or could not run.
 */
export async function pushBranch(dir: string, branch: string): Promise<"pushed" | "up_to_date"> {
  const refspec = `refs/heads/${branch}:refs/heads/${branch}`;
  let result: Awaited<ReturnType<typeof git>>;
  try {
    result = await git(
      dir,
      ["push", "--porcelain", "--set-upstream", "origin", refspec],
      await pushEnv(dir),
    );
  } catch (error) {
    throw new PushError(error instanceof Error ? error.message : String(error));
  }
  if (result.exitCode !== 0) {
    throw new PushError(explain(`${result.stderr}\n${result.stdout}`, result.exitCode, branch));
  }
  // --porcelain: one "<flag>\t<from>:<to>\t<summary>" line per ref; "=" is up to date.
  return /^=\t/m.test(result.stdout) ? "up_to_date" : "pushed";
}
