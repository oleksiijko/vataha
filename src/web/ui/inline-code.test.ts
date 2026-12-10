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
});
