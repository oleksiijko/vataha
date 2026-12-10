// Review comments on a task's diff become one follow-up message (docs/ARCHITECTURE.md, section 7).

export interface ReviewComment {
  path: string;
  /** 1-based, inclusive. */
  startLine: number;
  endLine: number;
  /** The selected diff lines as the user saw them. */
  snippet: string;
  comment: string;
}

/** A fence longer than any run of backticks in the text, so the snippet cannot close it. */
function fenceFor(text: string): string {
  const longest = Math.max(0, ...(text.match(/`+/g) ?? []).map((run) => run.length));
  return "`".repeat(Math.max(3, longest + 1));
}

const lines = (c: ReviewComment) =>
  c.startLine === c.endLine ? `line ${c.startLine}` : `lines ${c.startLine}–${c.endLine}`;

/**
 * The message the task receives for a set of review comments: one numbered entry per
 * comment, in file and line order, quoting the file, the line range and the snippet.
 * Throws when there is nothing to send.
 */
export function reviewMessage(comments: readonly ReviewComment[]): string {
  if (comments.length === 0) throw new RangeError("No review comments to send");
  const sorted = [...comments].sort(
    (a, b) => a.path.localeCompare(b.path) || a.startLine - b.startLine || a.endLine - b.endLine,
  );
  const entries = sorted.map((c, i) => {
    const fence = fenceFor(c.snippet);
    return [
      `${i + 1}. ${c.path}, ${lines(c)}:`,
      fence,
      c.snippet.replace(/\n+$/, ""),
      fence,
      c.comment.trim(),
    ].join("\n");
  });
  const count = comments.length === 1 ? "one comment" : `${comments.length} comments`;
  return [
    `I reviewed your changes and left ${count}. Address each, then end your turn.`,
    ...entries,
  ].join("\n\n");
}
