// Diffs as rows to render: the Changes tab's unified diff split per file, and the small
// before/after diff of a single file edit in the chat. Pure.

import type { ChangedFile } from "@shared/contracts";

export type DiffRow =
  | { kind: "hunk"; text: string }
  | {
      kind: "context" | "added" | "removed";
      text: string;
      oldLine: number | null;
      newLine: number | null;
    }
  /** "No newline at end of file" and similar markers. */
  | { kind: "note"; text: string };

/**
 * Splits `git diff` output into one section per file, matched to `files`. Git writes the
 * files in the same order as `--name-status`, so the order pairs them when the counts agree;
 * otherwise each section is matched by the path in its header.
 */
export function splitDiffByFile(diff: string, files: readonly ChangedFile[]): Map<string, string> {
  const sections: string[] = [];
  let current: string[] | null = null;
  for (const line of diff.split("\n")) {
    if (line.startsWith("diff --git ")) {
      if (current) sections.push(current.join("\n"));
      current = [line];
    } else if (current) {
      current.push(line);
    }
  }
  if (current) sections.push(current.join("\n"));

  const byPath = new Map<string, string>();
  if (sections.length === files.length) {
    files.forEach((file, index) => {
      const section = sections[index];
      if (section !== undefined) byPath.set(file.path, section);
    });
    return byPath;
  }
  for (const file of files) {
    const section = sections.find((s) => s.slice(0, s.indexOf("\n")).endsWith(` b/${file.path}`));
    if (section !== undefined) byPath.set(file.path, section);
  }
  return byPath;
}

const HUNK = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@(.*)$/;

/** The rows of one file's section: hunks and their lines, without the git headers. */
export function parseFileDiff(section: string): DiffRow[] {
  const rows: DiffRow[] = [];
  let oldLine = 0;
  let newLine = 0;
  let inHunk = false;
  for (const line of section.split("\n")) {
    const hunk = HUNK.exec(line);
    if (hunk) {
      inHunk = true;
      oldLine = Number(hunk[1]);
      newLine = Number(hunk[2]);
      rows.push({ kind: "hunk", text: line });
      continue;
    }
    if (!inHunk) continue;
    if (line.startsWith("\\")) rows.push({ kind: "note", text: line.slice(1).trim() });
    else if (line.startsWith("+")) {
      rows.push({ kind: "added", text: line.slice(1), oldLine: null, newLine: newLine++ });
    } else if (line.startsWith("-")) {
      rows.push({ kind: "removed", text: line.slice(1), oldLine: oldLine++, newLine: null });
    } else if (line.startsWith(" ")) {
      rows.push({ kind: "context", text: line.slice(1), oldLine: oldLine++, newLine: newLine++ });
    }
  }
  return rows;
}

/** Above this many line pairs the edit is shown as removed-then-added instead of matched. */
const MATCH_LIMIT = 1_000_000;
const CONTEXT = 3;

/**
 * A line diff of one edit (`oldText` → `newText`), with three lines of context around each
 * change. `oldText` null means a new file.
 */
/** A file's lines; the newline that ends the last line does not start another. */
function textLines(text: string): string[] {
  if (text === "") return [];
  const lines = text.split("\n");
  if (lines.at(-1) === "") lines.pop();
  return lines;
}

export function lineDiff(oldText: string | null, newText: string): DiffRow[] {
  const before = oldText === null ? [] : textLines(oldText);
  const after = textLines(newText);
  let start = 0;
  while (start < before.length && start < after.length && before[start] === after[start]) start++;
  let endBefore = before.length;
  let endAfter = after.length;
  while (endBefore > start && endAfter > start && before[endBefore - 1] === after[endAfter - 1]) {
    endBefore--;
    endAfter--;
  }
  const middle = matchLines(before.slice(start, endBefore), after.slice(start, endAfter));

  const all: Exclude<DiffRow, { kind: "hunk" | "note" }>[] = [];
  for (let i = 0; i < start; i++) {
    all.push({ kind: "context", text: before[i] ?? "", oldLine: i + 1, newLine: i + 1 });
  }
  let oldLine = start + 1;
  let newLine = start + 1;
  for (const op of middle) {
    if (op.kind === "context") {
      all.push({ kind: "context", text: op.text, oldLine: oldLine++, newLine: newLine++ });
    } else if (op.kind === "removed") {
      all.push({ kind: "removed", text: op.text, oldLine: oldLine++, newLine: null });
    } else {
      all.push({ kind: "added", text: op.text, oldLine: null, newLine: newLine++ });
    }
  }
  for (let i = endBefore; i < before.length; i++) {
    all.push({ kind: "context", text: before[i] ?? "", oldLine: oldLine++, newLine: newLine++ });
  }
  return withContext(all);
}

type Op = { kind: "context" | "added" | "removed"; text: string };

/** Longest-common-subsequence match of two line lists (the part between shared ends). */
function matchLines(a: string[], b: string[]): Op[] {
  // ponytail: O(n·m) table; past MATCH_LIMIT pairs show all removed then all added.
  if (a.length * b.length > MATCH_LIMIT) {
    return [
      ...a.map((text) => ({ kind: "removed" as const, text })),
      ...b.map((text) => ({ kind: "added" as const, text })),
    ];
  }
  const width = b.length + 1;
  const table = new Uint32Array((a.length + 1) * width);
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      table[i * width + j] =
        a[i] === b[j]
          ? (table[(i + 1) * width + j + 1] ?? 0) + 1
          : Math.max(table[(i + 1) * width + j] ?? 0, table[i * width + j + 1] ?? 0);
    }
  }
  const ops: Op[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      ops.push({ kind: "context", text: a[i] ?? "" });
      i++;
      j++;
    } else if ((table[(i + 1) * width + j] ?? 0) >= (table[i * width + j + 1] ?? 0)) {
      ops.push({ kind: "removed", text: a[i++] ?? "" });
    } else {
      ops.push({ kind: "added", text: b[j++] ?? "" });
    }
  }
  while (i < a.length) ops.push({ kind: "removed", text: a[i++] ?? "" });
  while (j < b.length) ops.push({ kind: "added", text: b[j++] ?? "" });
  return ops;
}

/** Keeps `CONTEXT` lines around each change and marks the gaps with a hunk row. */
function withContext(rows: Exclude<DiffRow, { kind: "hunk" | "note" }>[]): DiffRow[] {
  const keep = new Array<boolean>(rows.length).fill(false);
  rows.forEach((row, index) => {
    if (row.kind === "context") return;
    for (
      let k = Math.max(0, index - CONTEXT);
      k <= Math.min(rows.length - 1, index + CONTEXT);
      k++
    ) {
      keep[k] = true;
    }
  });
  const out: DiffRow[] = [];
  let skipped = false;
  rows.forEach((row, index) => {
    if (!keep[index]) {
      skipped = true;
      return;
    }
    if (skipped || (out.length === 0 && index > 0)) {
      out.push({ kind: "hunk", text: `@@ -${row.oldLine ?? ""} +${row.newLine ?? ""} @@` });
    }
    skipped = false;
    out.push(row);
  });
  return out;
}

/** Added and removed line counts of a set of rows. */
export function diffCounts(rows: readonly DiffRow[]): { added: number; removed: number } {
  let added = 0;
  let removed = 0;
  for (const row of rows) {
    if (row.kind === "added") added++;
    else if (row.kind === "removed") removed++;
  }
  return { added, removed };
}
