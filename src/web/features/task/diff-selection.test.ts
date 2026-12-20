import { expect, test } from "bun:test";
import { composeDiffMessage, type SelectedLine } from "./diff-selection";

test("selected ranges retain both line-number sides, separate gaps/files and cannot break the fence", () => {
  const lines: SelectedLine[] = [
    { path: "a.ts", index: 1, row: { kind: "removed", oldLine: 140, newLine: null, text: "old" } },
    { path: "a.ts", index: 2, row: { kind: "added", oldLine: null, newLine: 100, text: "```" } },
    { path: "a.ts", index: 4, row: { kind: "context", oldLine: 142, newLine: 102, text: "gap" } },
    {
      path: "other\n````file",
      index: 1,
      row: { kind: "added", oldLine: null, newLine: 1, text: "new" },
    },
  ];
  const prompt = composeDiffMessage("Please review", lines);
  expect(prompt).toStartWith("Please review\n\nSelected lines (review context):");
  expect(prompt).toContain("Old lines: 140–140; new lines: 100–100");
  expect(prompt).toContain("````diff\nFile: a.ts");
  expect(prompt).toContain("`````diff\nFile: other\n````file");
  expect(prompt.match(/File: a.ts/g)).toHaveLength(2);
  expect(composeDiffMessage("Only a message", [])).toBe("Only a message");
});
