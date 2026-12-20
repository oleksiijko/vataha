import { expect, test } from "bun:test";
import type { State, Task } from "@shared/contracts";
import { completions, taskRows, terminalText } from "./model";

test("terminal output strips escape commands and controls, retaining plain multiline text", () => {
  expect(terminalText("hello\x1b[2J\x1b]52;c;c2VjcmV0\x07\r\nworld\x00\x08")).toBe("hello\nworld");
  expect(terminalText("\x1b[31mred\x1b[0m\tfile")).toBe("red  file");
});

test("completion uses shared @ grammar, quotes paths, and never treats a path as a slash command", () => {
  expect(completions("Read @src/fi", 12, ["src/file name.ts"], [])[0]?.insert).toBe(
    '@"src/file name.ts" ',
  );
  expect(completions("user@host", 9, ["host"], [])).toEqual([]);
  expect(completions("@src/", 5, [], [{ name: "src", description: "wrong" }])).toEqual([]);
  expect(
    completions("/rev", 4, [], [{ name: "review", description: "Review changes" }])[0]?.insert,
  ).toBe("/review ");
});

test("project filtering keeps flow steps hidden until expanded and excludes archived tasks", () => {
  const task = (
    id: string,
    parentTaskId: string | null,
    projectId = "one",
    archivedAt: number | null = null,
  ) => ({ id, parentTaskId, projectId, archivedAt, position: 1, createdAt: 1 }) as Task;
  const state = {
    tasks: [
      task("flow", null),
      task("step", "flow"),
      task("other", null, "two"),
      task("archived", null, "one", 2),
    ],
  } as State;
  expect(taskRows(state, "one", new Set()).map((row) => row.id)).toEqual(["flow"]);
  expect(taskRows(state, "one", new Set(["flow"])).map((row) => row.id)).toEqual(["flow", "step"]);
  expect(taskRows(state, null, new Set()).map((row) => row.id)).toEqual(["flow", "other"]);
});
