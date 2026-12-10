import { describe, expect, test } from "bun:test";
import type { ChangedFile } from "@shared/contracts";
import { diffCounts, lineDiff, parseFileDiff, splitDiffByFile } from "./diff";

const file = (path: string, status: ChangedFile["status"] = "modified"): ChangedFile => ({
  path,
  oldPath: null,
  status,
  added: 0,
  removed: 0,
  binary: false,
});

const UNIFIED = [
  "diff --git a/src/a.ts b/src/a.ts",
  "index 1111111..2222222 100644",
  "--- a/src/a.ts",
  "+++ b/src/a.ts",
  "@@ -1,3 +1,3 @@",
  " one",
  "-two",
  "+TWO",
  " three",
  "diff --git a/new file.md b/new file.md",
  "new file mode 100644",
  "--- /dev/null",
  "+++ b/new file.md",
  "@@ -0,0 +1 @@",
  "+hello",
  "\\ No newline at end of file",
  "",
].join("\n");

describe("splitDiffByFile", () => {
  test("pairs sections with files by order", () => {
    const sections = splitDiffByFile(UNIFIED, [file("src/a.ts"), file("new file.md", "added")]);
    expect([...sections.keys()]).toEqual(["src/a.ts", "new file.md"]);
    expect(sections.get("new file.md")).toContain("+hello");
  });

  test("falls back to the header path when the counts differ", () => {
    const sections = splitDiffByFile(UNIFIED, [file("new file.md", "added")]);
    expect(sections.get("new file.md")).toContain("+hello");
  });

  test("an empty diff has no sections", () => {
    expect(splitDiffByFile("", [file("x")]).size).toBe(0);
  });
});

describe("parseFileDiff", () => {
  test("hunks with line numbers, headers dropped", () => {
    const section =
      splitDiffByFile(UNIFIED, [file("src/a.ts"), file("new file.md")]).get("src/a.ts") ?? "";
    expect(parseFileDiff(section)).toEqual([
      { kind: "hunk", text: "@@ -1,3 +1,3 @@" },
      { kind: "context", text: "one", oldLine: 1, newLine: 1 },
      { kind: "removed", text: "two", oldLine: 2, newLine: null },
      { kind: "added", text: "TWO", oldLine: null, newLine: 2 },
      { kind: "context", text: "three", oldLine: 3, newLine: 3 },
    ]);
  });

  test("keeps the no-newline marker as a note", () => {
    const section =
      splitDiffByFile(UNIFIED, [file("a"), file("new file.md")]).get("new file.md") ?? "";
    expect(parseFileDiff(section).at(-1)).toEqual({
      kind: "note",
      text: "No newline at end of file",
    });
  });
});

describe("lineDiff", () => {
  test("a new file is all added", () => {
    const rows = lineDiff(null, "a\nb");
    expect(diffCounts(rows)).toEqual({ added: 2, removed: 0 });
  });

  test("an edit keeps three lines of context and marks skipped lines", () => {
    const before = ["1", "2", "3", "4", "5", "6", "7", "8", "9", "10"].join("\n");
    const after = before.replace("8", "eight");
    const rows = lineDiff(before, after);
    expect(rows[0]).toEqual({ kind: "hunk", text: "@@ -5 +5 @@" });
    expect(
      rows.filter((r) => r.kind !== "hunk").map((r) => ("oldLine" in r ? r.text : "")),
    ).toEqual(["5", "6", "7", "8", "eight", "9", "10"]);
    expect(diffCounts(rows)).toEqual({ added: 1, removed: 1 });
  });

  test("matches moved and inserted lines", () => {
    const rows = lineDiff("a\nb\nc", "a\nx\nb\nc\ny");
    expect(rows.map((r) => r.kind)).toEqual(["context", "added", "context", "context", "added"]);
  });

  test("identical text has no rows", () => {
    expect(lineDiff("same", "same")).toEqual([]);
  });

  test("the newline ending a file adds no empty last line", () => {
    const rows = lineDiff("a\nb\n", "a\nc\n");
    expect(rows.filter((r) => r.kind !== "hunk").map((r) => ("text" in r ? r.text : ""))).toEqual([
      "a",
      "b",
      "c",
    ]);
  });
});
