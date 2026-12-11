import { expect, test } from "bun:test";
import { nameInput } from "./contracts";
import { nameIdentity, unusedName } from "./names";

test.each(["👩‍💻", "🇺🇦", "👩🏽", "x\u0301\u0308\u0327"])(
  "suffixing does not split the grapheme %s",
  (grapheme) => {
    const prefix = "a".repeat(66);
    const name = prefix + grapheme + "b".repeat(80 - prefix.length - grapheme.length);
    const taken = new Set([nameIdentity(name)]);
    const first = unusedName(name, taken, "imported");
    expect(first).toBe(`${prefix} (imported)`);
    expect(nameInput.safeParse(first).success).toBe(true);
    taken.add(nameIdentity(first));
    expect(unusedName(name, taken, "imported")).toBe(`${prefix} (imported 2)`);
  },
);

test("copy suffixes validate complete emoji and combining names", () => {
  for (const name of ["🙂".repeat(40), `${"a".repeat(70)}👩‍💻bbbbb`]) {
    const copy = unusedName(name, new Set(), "copy");
    expect(nameInput.safeParse(copy).success).toBe(true);
    expect(copy.length).toBeLessThanOrEqual(80);
  }
});
