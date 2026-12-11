// Adapted from agetor (MIT). See THIRD_PARTY_NOTICES.md.
import type { DiffRow } from "./diff";
export interface SelectedLine {
  path: string;
  index: number;
  row: Exclude<DiffRow, { kind: "hunk" | "note" }>;
}

/** Disjoint ranges stay separate, and old/new line numbers never get mixed. */
export function composeDiffMessage(text: string, lines: readonly SelectedLine[]): string {
  const groups: SelectedLine[][] = [];
  for (const line of lines) {
    const group = groups.at(-1);
    const last = group?.at(-1);
    if (group && last?.path === line.path && last.index + 1 === line.index) group.push(line);
    else groups.push([line]);
  }
  const snippets = groups.map((group) => {
    const oldLines = group.flatMap(({ row }) => (row.oldLine === null ? [] : [row.oldLine]));
    const newLines = group.flatMap(({ row }) => (row.newLine === null ? [] : [row.newLine]));
    const range = (numbers: number[]) =>
      numbers.length ? `${numbers[0]}–${numbers.at(-1)}` : "none";
    const content = `File: ${group[0]?.path}\nOld lines: ${range(oldLines)}; new lines: ${range(newLines)}\n${group.map(({ row }) => `${row.kind === "added" ? "+" : row.kind === "removed" ? "-" : " "}${row.text}`).join("\n")}`;
    const fence = "`".repeat(
      Math.max(3, ...[...content.matchAll(/`+/g)].map((match) => match[0].length + 1)),
    );
    return `${fence}diff\n${content}\n${fence}`;
  });
  return [
    text.trim(),
    snippets.length ? `Selected lines (review context):\n\n${snippets.join("\n\n")}` : "",
  ]
    .filter(Boolean)
    .join("\n\n");
}
