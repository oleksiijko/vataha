import { expect, test } from "bun:test";
import { reviewMessage } from "./review";

test("one comment becomes one entry with the file, the line and the snippet", () => {
  expect(
    reviewMessage([
      {
        path: "src/a.ts",
        startLine: 4,
        endLine: 4,
        snippet: "+const x = 1;\n",
        comment: " Use let. ",
      },
    ]),
  ).toBe(
    [
      "I reviewed your changes and left one comment. Address each, then end your turn.",
      "",
      "1. src/a.ts, line 4:",
      "```",
      "+const x = 1;",
      "```",
      "Use let.",
    ].join("\n"),
  );
});

test("comments are ordered by file and line, ranges use an en dash", () => {
  const message = reviewMessage([
    { path: "src/b.ts", startLine: 1, endLine: 1, snippet: "b", comment: "third" },
    { path: "src/a.ts", startLine: 10, endLine: 12, snippet: "a2", comment: "second" },
    { path: "src/a.ts", startLine: 2, endLine: 3, snippet: "a1", comment: "first" },
  ]);
  expect(message).toStartWith("I reviewed your changes and left 3 comments.");
  const order = ["1. src/a.ts, lines 2–3:", "2. src/a.ts, lines 10–12:", "3. src/b.ts, line 1:"];
  const positions = order.map((line) => message.indexOf(line));
  expect(positions.every((p) => p >= 0)).toBe(true);
  expect(positions).toEqual([...positions].sort((a, b) => a - b));
});

test("a snippet with backticks cannot close its fence", () => {
  const message = reviewMessage([
    { path: "README.md", startLine: 1, endLine: 3, snippet: "```js\nx\n```", comment: "ok" },
  ]);
  expect(message).toContain("````\n```js\nx\n```\n````");
});

test("an empty list is refused", () => {
  expect(() => reviewMessage([])).toThrow(RangeError);
});
