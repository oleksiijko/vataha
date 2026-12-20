import { expect, test } from "bun:test";
import { findHiddenChar } from "./hidden-chars";
import { deriveTitle } from "./task-display";

test.each([
  { name: "woman-technologist ZWJ emoji", prefixLength: 58, emoji: "👩‍💻" },
  { name: "flag emoji", prefixLength: 59, emoji: "🇺🇦" },
])("deriveTitle never splits a $name at the title boundary", ({ prefixLength, emoji }) => {
  const prefix = "a".repeat(prefixLength);
  const title = deriveTitle(`${prefix}${emoji} more text after the emoji`);

  expect(findHiddenChar(title, "line")).toBeNull();
  expect([`${prefix}…`, `${prefix}${emoji}…`]).toContain(title);
});

test("a Persian half-space stays between letters and never dangles before the ellipsis", () => {
  const word = "می\u200cروم";
  const input = `${"x".repeat(57)}${word} ادامه`;
  expect(findHiddenChar(input, "line")).toBeNull();
  expect(deriveTitle(word)).toBe(word);
  expect(findHiddenChar(deriveTitle(input), "line")).toBeNull();
});

test("a single oversized grapheme cannot produce an empty or overlong title", () => {
  const title = deriveTitle(`e${"\u0301".repeat(250)}`);
  expect(title).toBe("Untitled task");
});
