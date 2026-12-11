import { describe, expect, test } from "bun:test";
import { codeSpans } from "./inline-code";

describe("codeSpans", () => {
  test("backtick spans become the odd parts", () => {
    expect(codeSpans("The check `bun test` failed with exit code 1.")).toEqual([
      "The check ",
      "bun test",
      " failed with exit code 1.",
    ]);
    expect(codeSpans("`a` and `b`")).toEqual(["", "a", " and ", "b", ""]);
  });

  test("text without a pair stays as it is", () => {
    expect(codeSpans("no code here")).toEqual(["no code here"]);
    expect(codeSpans("one ` backtick")).toEqual(["one ` backtick"]);
    expect(codeSpans("`across\nlines`")).toEqual(["`across\nlines`"]);
    expect(codeSpans("it's `odd")).toEqual(["it's `odd"]);
    expect(codeSpans("")).toEqual([""]);
  });

  test("a longer fence holds backticks, as in Markdown", () => {
    expect(codeSpans("run `` git push origin 'a`b' `` now")).toEqual([
      "run ",
      "git push origin 'a`b'",
      " now",
    ]);
    expect(codeSpans("``a`b``")).toEqual(["", "a`b", ""]);
    // A fence closes only on a run of its own length.
    expect(codeSpans("``a`")).toEqual(["``a`"]);
    expect(codeSpans("`a``b`")).toEqual(["", "a``b", ""]);
    // One space on each side is padding; a span of spaces is kept.
    expect(codeSpans("`` `x ``")).toEqual(["", "`x", ""]);
    expect(codeSpans("` `")).toEqual(["", " ", ""]);
  });
});

test("literal executable text retains shell syntax, newlines and long values", async () => {
  const { createElement } = await import("react");
  const { renderToStaticMarkup } = await import("react-dom/server");
  const { InlineCode } = await import("./inline-code");
  for (const text of [
    'echo "`printf hidden`"',
    'echo "$(printf hidden)"',
    "first\nsecond",
    "x".repeat(5000),
  ]) {
    const html = renderToStaticMarkup(createElement(InlineCode, { text, literal: true }));
    const escaped = text
      .replaceAll("&", "&amp;")
      .replaceAll('"', "&quot;")
      .replaceAll("'", "&#x27;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;");
    expect(html).toContain(`>${escaped}</code>`);
    expect(html).toContain("whitespace-pre-wrap");
  }
});
