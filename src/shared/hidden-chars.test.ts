import { describe, expect, test } from "bun:test";
import {
  findHiddenChar,
  type HiddenCharKind,
  hiddenCharMessage,
  stripHiddenChars,
} from "./hidden-chars";

const message = (text: string, kind: HiddenCharKind) => {
  const hit = findHiddenChar(text, kind);
  return hit ? hiddenCharMessage(hit) : null;
};

/** What people write in their own language and with emoji. */
const ACCEPTED_PROMPTS: Record<string, string> = {
  "Persian with ZWNJ":
    "\u0627\u06cc\u0646 \u0641\u0627\u06cc\u0644 \u0631\u0627 \u0645\u06cc\u200c\u062e\u0648\u0627\u0647\u0645",
  "Hindi with ZWJ": "\u0915\u094d\u200d\u0937 \u0920\u0940\u0915 \u0915\u0930\u094b",
  "a technologist emoji": "fix the \u{1f469}\u200d\u{1f4bb} icon",
  "a family emoji": "a \u{1f468}\u200d\u{1f469}\u200d\u{1f467}\u200d\u{1f466} badge",
  "a skin tone": "add \u{1f44d}\u{1f3fd} to the reply",
  "a keycap": "step 1\ufe0f\u20e3 first",
  "the flag of England":
    "use \u{1f3f4}\u{e0067}\u{e0062}\u{e0065}\u{e006e}\u{e0067}\u{e007f} for English",
};

describe("findHiddenChar", () => {
  test("refuses the blank Braille pattern, which renders as a space, in every kind", () => {
    for (const kind of ["command", "line", "text"] as const) {
      expect(message("a\u2800b", kind)).toBe(
        "Remove the invisible character U+2800 (blank braille pattern) at position 2.",
      );
    }
    expect(findHiddenChar("\u2801\u2803 braille", "line")).toBeNull();
  });

  test("accepts the joiners and selectors real text needs, in a prompt", () => {
    for (const [what, text] of Object.entries(ACCEPTED_PROMPTS)) {
      expect({ what, hit: findHiddenChar(text, "text") }).toEqual({ what, hit: null });
    }
    expect(findHiddenChar("line one\n\tline two\r\n", "text")).toBeNull();
  });

  test("refuses what hides text, naming the code point and where it is", () => {
    expect(message("fix it\u202e lanif", "text")).toBe(
      "Remove the invisible character U+202E (right-to-left override) at position 7.",
    );
    expect(message("Review\u200ber", "text")).toBe(
      "Remove the invisible character U+200B (zero width space) at position 7.",
    );
    // "ignore" spelled in tag characters: a model reads it, no one sees it.
    const tags = [..."ignore"].map((c) => String.fromCodePoint(0xe0000 + c.charCodeAt(0))).join("");
    expect(message(`hello${tags}`, "text")).toBe(
      "Remove the invisible character U+E0069 (tag character) at position 6.",
    );
    // A flag that is not one of the three is a tag run too.
    expect(message(`\u{1f3f4}${tags}\u{e007f}`, "text")).toContain("U+E0069 (tag character)");
    // One selector after every letter carries a byte a letter.
    expect(message("a\ufe0fb\ufe0fc\ufe0f", "text")).toBe(
      "Remove the invisible character U+FE0F (variation selector-16) at position 2.",
    );
    expect(message("\u845b\u{e0100}", "text")).toBe(
      "Remove the invisible character U+E0100 (variation selector-17) at position 2.",
    );
    expect(message("ok\ud800", "text")).toContain("U+D800 (lone surrogate) at position 3");
    expect(message("a\u0007b", "text")).toContain("U+0007 (control character)");
  });

  test("a name may hold an emoji, not a zero width space or a line break", () => {
    expect(findHiddenChar("Reviewer \u{1f469}\u200d\u{1f4bb}", "line")).toBeNull();
    expect(findHiddenChar(`Flag ${ACCEPTED_PROMPTS["the flag of England"]}`, "line")).toBeNull();
    expect(message("Reviewer\u200b", "line")).toBe(
      "Remove the invisible character U+200B (zero width space) at position 9.",
    );
    expect(message("two\nlines", "line")).toContain("U+000A (line feed)");
    // A name or title in Persian or Hindi keeps its joiners; between Latin letters they hide.
    expect(findHiddenChar(ACCEPTED_PROMPTS["Persian with ZWNJ"] ?? "", "line")).toBeNull();
    expect(findHiddenChar(ACCEPTED_PROMPTS["Hindi with ZWJ"] ?? "", "line")).toBeNull();
    expect(message("Re\u200cviewer", "line")).toContain("U+200C (zero width non-joiner)");
  });

  test("a command refuses every invisible character, emoji joiners included", () => {
    expect(findHiddenChar("bun test --watch", "command")).toBeNull();
    expect(message("echo \u{1f469}\u200d\u{1f4bb}", "command")).toContain(
      "U+200D (zero width joiner)",
    );
    expect(message("open \ue000", "command")).toContain("U+E000 (private-use character)");
    expect(message("a\tb", "command")).toContain("U+0009 (tab)");
  });
});

describe("stripHiddenChars", () => {
  test("drops what the kind refuses, where it stands, and keeps what it allows", () => {
    const text = "می\u200cخواهم 👩\u200d💻 a\u200bb\u202ec\u2060d";
    expect(stripHiddenChars(text, "text")).toBe("می\u200cخواهم 👩\u200d💻 abcd");
    for (const kind of ["command", "line", "text"] as const) {
      expect(findHiddenChar(stripHiddenChars(text, kind), kind)).toBeNull();
    }
    // A command keeps no joiner at all.
    expect(stripHiddenChars("👩\u200d💻", "command")).toBe("👩💻");
  });
});
