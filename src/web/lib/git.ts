import type { Task } from "@shared/contracts";
import { codeSpan, forcePushCommand } from "@shared/pull-request";

// A task's git state in words, and the actions it offers: the one place the Git section and
// the board's badge read them from (docs/ARCHITECTURE.md, section 21).

type GitTask = Pick<Task, "git" | "pullRequest" | "branch" | "status" | "archivedAt" | "launch">;

const plural = (count: number, one: string, many = `${one}s`) =>
  `${count} ${count === 1 ? one : many}`;

/** Where the branch goes: GitHub when origin is there, otherwise plain "origin". */
const remoteName = (task: Pick<Task, "git">) =>
  task.git?.remote?.provider === "github" ? "GitHub" : (task.git?.remote?.host ?? "origin");

/** The Git section's status line; null until git has been read. */
export function gitStatusLine(task: Pick<Task, "git" | "pullRequest">): string | null {
  const { git, pullRequest: pr } = task;
  if (!git) return null;
  switch (git.state) {
    case "no_changes":
      return "No changes";
    case "uncommitted":
      return `Uncommitted changes (${plural(git.uncommitted, "file")})`;
    case "committed":
      return `Committed (${git.unpushed} not pushed)`;
    case "diverged":
      return "Diverged";
    case "pushed":
      return "Pushed";
    case "pr_open":
      return pr ? `${pr.provider === "gitlab" ? "MR" : "PR"} #${pr.number} open` : "Pushed";
    case "pr_merged":
      return pr ? `${pr.provider === "gitlab" ? "MR" : "PR"} #${pr.number} merged` : "Pushed";
    case "pr_closed":
      return pr ? `${pr.provider === "gitlab" ? "MR" : "PR"} #${pr.number} closed` : "Pushed";
  }
}

/** Why a diverged branch cannot be pushed, ending in the command that would replace it. */
export function divergedSentence(task: Pick<Task, "git" | "branch">): string {
  const command = forcePushCommand(task.branch ?? "<branch>");
  return `The branch on ${remoteName(task)} has commits this branch no longer has. Vataha never force-pushes: ask the agent to bring them back, or replace them yourself: ${codeSpan(command)}`;
}

export type GitBadge = {
  label: string;
  /** The tooltip, and what a screen reader hears. */
  words: string;
  tone: "default" | "success" | "warning";
};

/** The board card's chip: only committed, pushed, an open or merged PR, and diverged show one. */
export function gitBadge(task: Pick<Task, "git" | "pullRequest">): GitBadge | null {
  const { git, pullRequest: pr } = task;
  if (!git) return null;
  switch (git.state) {
    case "committed":
      return {
        label: "Committed",
        words: `Committed; ${plural(git.unpushed, "commit")} not pushed`,
        tone: "default",
      };
    case "pushed":
      return { label: "Pushed", words: `Pushed to ${remoteName(task)}`, tone: "default" };
    case "pr_open":
      return pr
        ? {
            label: `${pr.provider === "gitlab" ? "MR" : "PR"} #${pr.number}`,
            words: `${pr.provider === "gitlab" ? "Merge request" : "Pull request"} #${pr.number} is open`,
            tone: "default",
          }
        : null;
    case "pr_merged":
      return pr
        ? {
            label: "Merged",
            words: `${pr.provider === "gitlab" ? "Merge request" : "Pull request"} #${pr.number} was merged`,
            tone: "success",
          }
        : null;
    case "diverged":
      return {
        label: "Diverged",
        words: `Diverged: the branch on ${remoteName(task)} has commits this branch lacks`,
        tone: "warning",
      };
    default:
      return null;
  }
}

export type GitAction = "commit" | "push" | "pullRequest" | "markDone";

/**
 * What the Git section offers now, the primary one first: Commit while files are changed,
 * then a pull request when origin is on GitHub, else Push; Mark done once the PR is merged.
 * A diverged branch offers nothing here (its command is shown instead), and one whose PR
 * state comes first still offers no push while origin's copy has commits it lacks.
 */
export function gitActions(task: GitTask): GitAction[] {
  const { git, pullRequest: pr } = task;
  if (!git || !task.branch || task.archivedAt !== null || git.state === "diverged") return [];
  const actions: GitAction[] = [];
  if (pr?.state === "merged" && task.status !== "done") actions.push("markDone");
  if (git.uncommitted > 0 && task.launch?.autonomy !== "workspace") actions.push("commit");
  const remote = git.remote;
  const onGitHub = remote?.provider != null;
  const canPush = remote !== null && git.unpushed > 0 && git.behind === 0;
  const prOffered =
    onGitHub &&
    git.behind === 0 &&
    pr?.state !== "open" &&
    (git.unpushed > 0 || (git.pushed && pr?.state !== "merged"));
  if (prOffered) actions.push("pullRequest");
  if (canPush) actions.push("push");
  return actions;
}

/** Why the agent cannot commit or the remote rules out the next step. */
export function gitNote(task: Pick<Task, "git" | "launch">): string | null {
  const git = task.git;
  if (git?.uncommitted && task.launch?.autonomy === "workspace") {
    return "Review and commit changes in the task’s worktree.";
  }
  if (!git || (git.unpushed === 0 && !git.pushed)) return null;
  if (git.remote === null) return "The repository has no origin remote to push to.";
  if (git.remote.provider === null && git.remote.host !== null) {
    return `Pull requests for ${git.remote.host} are not offered yet.`;
  }
  return null;
}
