import { expect, test } from "bun:test";
import { fontShortcut, parseFontSize } from "./font-size";

test("font shortcuts clamp, reset, and leave unrelated browser shortcuts alone", () => {
  const key = (key: string) => ({ key, ctrlKey: true, metaKey: false, altKey: false });
  expect(fontShortcut(key("="), 150)).toBe(150);
  expect(fontShortcut(key("-"), 80)).toBe(80);
  expect(fontShortcut(key("0"), 140)).toBe(100);
  expect(fontShortcut({ ...key("+"), ctrlKey: false }, 100)).toBeNull();
  expect(fontShortcut(key("k"), 100)).toBeNull();
  expect(parseFontSize("120")).toBe(120);
  expect(parseFontSize("NaN")).toBe(100);
  expect(parseFontSize("999")).toBe(100);
});
