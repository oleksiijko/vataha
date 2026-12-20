// What a new pull request is prefilled with (docs/ARCHITECTURE.md, section 21). The core
// uses it for fields a request leaves out; the dialog shows the same text to edit. Also the
// commands the core and the Git section name for a branch, and how a sentence quotes them.

import type { Task } from "./contracts";
import { PULL_REQUEST_DRAFT_BODY_MAX } from "./limits";

/** The task's title, and its prompt shortened to PULL_REQUEST_DRAFT_BODY_MAX characters. */
export function pullRequestDraft(
  task: Pick<Task, "title" | "prompt" | "issueNumber" | "issueUrl">,
): {
  title: string;
  body: string;
} {
  const prompt = task.prompt.trim();
  const chars = [...prompt];
  const body =
    chars.length <= PULL_REQUEST_DRAFT_BODY_MAX
      ? prompt
      : `${chars
          .slice(0, PULL_REQUEST_DRAFT_BODY_MAX - 1)
          .join("")
          .trimEnd()}…`;
  // A fork PR targets another repository: keep imported issue provenance explicit.
  const closing = task.issueUrl
    ? `Closes ${task.issueUrl}`
    : task.issueNumber
      ? `Closes #${task.issueNumber}`
      : "";
  return { title: task.title.trim(), body: closing ? `${body}\n\n${closing}` : body };
}

/** `text` as one shell word: as it is when plain, else single-quoted. */
export function shellWord(text: string): string {
  return /^[\w./-]+$/.test(text) ? text : `'${text.replaceAll("'", `'\\''`)}'`;
}

/**
 * The command that replaces origin's copy of a diverged branch. Vataha never runs it; the
 * refusal and the Git section show it to copy.
 */
export function forcePushCommand(branch: string): string {
  return `git push --force-with-lease origin ${shellWord(branch)}`;
}

/**
 * `text` as a Markdown code span in a sentence: fenced by one backtick more than its longest
 * run, padded when it starts or ends with one. A project's branch template may hold backticks.
 */
export function codeSpan(text: string): string {
  const longest = Math.max(0, ...(text.match(/`+/g) ?? []).map((run) => run.length));
  const fence = "`".repeat(longest + 1);
  const pad = text.startsWith("`") || text.endsWith("`") ? " " : "";
  return `${fence}${pad}${text}${pad}${fence}`;
}
