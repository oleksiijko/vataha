// What a new pull request is prefilled with (docs/ARCHITECTURE.md, section 21). The core
// uses it for fields a request leaves out; the dialog shows the same text to edit.

import type { Task } from "./contracts";
import { PULL_REQUEST_DRAFT_BODY_MAX } from "./limits";

/** The task's title, and its prompt shortened to PULL_REQUEST_DRAFT_BODY_MAX characters. */
export function pullRequestDraft(task: Pick<Task, "title" | "prompt">): {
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
  return { title: task.title.trim(), body };
}
