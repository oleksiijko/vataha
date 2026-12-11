import { expect, test } from "bun:test";
import type { NoteView } from "@shared/contracts";
import { limitEdits, limitsDraft } from "./limits-model";
import { noteFileHref, noteInput } from "./notes-model";

test("limits keep zero, reset only edited fields, and convert seconds to milliseconds", () => {
  const base = { checkRounds: 0, checkTimeoutMs: 90000, taskTokenBudget: null };
  const draft = limitsDraft(base);
  expect(draft.checkRounds).toBe("0");
  expect(draft.checkTimeoutMs).toBe("90");
  expect(draft.taskTokenBudget).toBe("");
  expect(limitEdits(draft, base)).toEqual({});
  expect(limitEdits({ ...draft, checkTimeoutMs: "45", checkRounds: "" }, base)).toEqual({
    checkTimeoutMs: 45000,
    checkRounds: undefined,
  });
});

test("editing a note sends references without stale hashes or author metadata", () => {
  const note: NoteView = {
    id: "note12345678",
    projectId: "proj12345678",
    kind: "fact",
    title: "Bun",
    body: "Use Bun",
    author: "agent",
    sourceTaskId: "task12345678",
    refs: [{ path: "README.md", line: 2, hash: "a".repeat(64) }],
    createdAt: 1,
    updatedAt: 2,
    revision: 1,
    freshness: "stale",
  };
  expect(noteInput(note)).toEqual({
    kind: "fact",
    title: "Bun",
    body: "Use Bun",
    refs: [{ path: "README.md", line: 2 }],
  });
  const link = new URL(noteFileHref(note.sourceTaskId ?? "", "src/a & b.ts"), "http://localhost");
  expect(link.pathname).toBe("/tasks/task12345678");
  expect(link.searchParams.get("view")).toBe("changes");
  expect(link.searchParams.get("file")).toBe("src/a & b.ts");
});
