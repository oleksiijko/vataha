// Adapted from agetor (MIT). See THIRD_PARTY_NOTICES.md.
//
// Characters that make text read differently from what it is. They render as nothing, so no
// preview can show them: a bidi override turns a command around, a zero-width space makes
// two names that differ look the same, and tag characters or variation selectors can spell
// out a whole hidden instruction a model still reads. The one check for every field a person
// or an agent types; each field picks its kind:
//
// - `command`: commands, ids, handles, URLs, paths. Every control, format, private-use and
//   default-ignorable character and every lone surrogate is refused.
// - `line`: names, titles, labels, paths. Controls, lone surrogates and invisible characters
//   are refused, except where real text needs one (below).
// - `text`: prompts, instructions, messages. As `line`, but tab, line feed and carriage
//   return, the line and paragraph separators and the combining grapheme joiner are allowed.
//
// The invisible characters are every Default_Ignorable_Code_Point plus the interlinear
// annotations and the blank Braille pattern. A few are allowed back, each only right after the visible character it
// belongs to (so never two in a row), which leaves no free position to hide bits in:
// - U+FE0E/FE0F after an emoji, or after 0-9, # or * that a keycap U+20E3 follows;
// - a Mongolian free variation selector after a Mongolian letter;
// - ZWJ between an emoji (or its skin tone or U+FE0F) and the emoji it joins;
// - ZWJ and ZWNJ between two letters or marks of a script that shapes with them (the Persian
//   half-space, a Hindi half-form), so a name or title in such a script is ordinary;
// - `text` only: the combining grapheme joiner before the combining mark it holds apart;
// - the tag characters of the three flags Unicode recommends (England, Scotland, Wales).
// The soft hyphen, LRM/RLM/ALM and the other variation selectors are refused everywhere: a
// model reads the same text without them, and one after any letter or ideograph would be a
// channel.

export const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

export type HiddenCharKind = "command" | "line" | "text";

export interface HiddenChar {
  codePoint: number;
  /** Where it is, counted in characters (code points) from 0. */
  index: number;
}

const COMMAND_REFUSED_RE =
  /^[\p{Cc}\p{Cf}\p{Co}\p{Default_Ignorable_Code_Point}\u2028\u2029\u2800]$/u;
const CONTROL_RE = /^\p{Cc}$/u;
// The blank Braille pattern is a symbol, not a default-ignorable, but renders as a space.
const INVISIBLE_RE = /^[\p{Default_Ignorable_Code_Point}\ufff9-\ufffb\u2028\u2029\u2800]$/u;
const PRIVATE_USE_RE = /^\p{Co}$/u;
const ZWJ = 0x200d;
const ZWNJ = 0x200c;
const CGJ = 0x034f;
const KEYCAP = "\u20e3";
const PICTOGRAPH_RE = /^\p{Extended_Pictographic}$/u;
/** What a ZWJ in an emoji sequence follows: the emoji, its skin tone, or its U+FE0F. */
const EMOJI_BEFORE_ZWJ_RE = /^(?:[\p{Extended_Pictographic}\p{Emoji_Modifier}]|\ufe0f)$/u;
const KEYCAP_BASE_RE = /^[0-9#*]$/;
const MONGOLIAN_LETTER_RE = /^(?=\p{L})\p{Script=Mongolian}$/u;
const LETTER_OR_MARK_RE = /^[\p{L}\p{M}]$/u;
const MARK_RE = /^\p{M}$/u;
/** Not visible: selectors and the CGJ are marks and the Hangul fillers are letters, so every
 *  letter, mark or script test below also requires a visible character. */
const IGNORABLE_OR_SPACE_RE = /^[\p{Default_Ignorable_Code_Point}\p{White_Space}\p{Cc}]$/u;
/** Letters and marks of the scripts that shape with ZWJ/ZWNJ, by script extension. */
const JOINING_SCRIPT_RE =
  /^[\p{scx=Arabic}\p{scx=Syriac}\p{scx=Nko}\p{scx=Mongolian}\p{scx=Adlam}\p{scx=Hanifi_Rohingya}\p{scx=Devanagari}\p{scx=Bengali}\p{scx=Gurmukhi}\p{scx=Gujarati}\p{scx=Oriya}\p{scx=Tamil}\p{scx=Telugu}\p{scx=Kannada}\p{scx=Malayalam}\p{scx=Sinhala}\p{scx=Myanmar}\p{scx=Khmer}\p{scx=Tibetan}]$/u;
/** The flags of England, Scotland and Wales: a black flag, tag letters, a cancel tag. */
const TAG_FLAG_G =
  /\u{1f3f4}\u{e0067}\u{e0062}(?:\u{e0065}\u{e006e}\u{e0067}|\u{e0073}\u{e0063}\u{e0074}|\u{e0077}\u{e006c}\u{e0073})\u{e007f}/gu;

/** The code point that ends just before UTF-16 offset `at`, or "". */
function charBefore(text: string, at: number): string {
  if (at <= 0) return "";
  const lo = text.charCodeAt(at - 1);
  if (at >= 2 && lo >= 0xdc00 && lo <= 0xdfff) {
    const hi = text.charCodeAt(at - 2);
    if (hi >= 0xd800 && hi <= 0xdbff) return text.slice(at - 2, at);
  }
  return text.slice(at - 1, at);
}

/** The code point that starts at UTF-16 offset `at`, or "". */
function charAt(text: string, at: number): string {
  const cp = text.codePointAt(at);
  return cp === undefined ? "" : String.fromCodePoint(cp);
}

const visible = (ch: string) => ch !== "" && !IGNORABLE_OR_SPACE_RE.test(ch);

/** ZWJ/ZWNJ between two visible letters or marks of a joining script. */
const inJoiningScript = (before: string, after: string) =>
  visible(before) &&
  visible(after) &&
  LETTER_OR_MARK_RE.test(before) &&
  LETTER_OR_MARK_RE.test(after) &&
  JOINING_SCRIPT_RE.test(before) &&
  JOINING_SCRIPT_RE.test(after);

/** Whether the invisible `ch` at UTF-16 offset `at` is refused where it stands. */
function refusedInvisible(ch: string, text: string, at: number, multiline: boolean): boolean {
  const cp = ch.codePointAt(0) ?? 0;
  if (cp === 0x2028 || cp === 0x2029) return !multiline;
  const before = charBefore(text, at);
  if (!before) return true;
  const after = charAt(text, at + ch.length);
  if (cp === 0xfe0e || cp === 0xfe0f) {
    return !(PICTOGRAPH_RE.test(before) || (KEYCAP_BASE_RE.test(before) && after === KEYCAP));
  }
  if ((cp >= 0x180b && cp <= 0x180d) || cp === 0x180f) return !MONGOLIAN_LETTER_RE.test(before);
  if (cp === ZWJ) {
    if (EMOJI_BEFORE_ZWJ_RE.test(before) && PICTOGRAPH_RE.test(after)) return false;
    return !inJoiningScript(before, after);
  }
  if (cp === ZWNJ) return !inJoiningScript(before, after);
  if (cp === CGJ) {
    return !(
      multiline &&
      visible(before) &&
      visible(after) &&
      LETTER_OR_MARK_RE.test(before) &&
      MARK_RE.test(after)
    );
  }
  return true;
}

/** UTF-16 offsets of the tag characters that belong to one of the allowed flags. */
function flagTags(text: string): Set<number> {
  const tags = new Set<number>();
  for (const m of text.matchAll(TAG_FLAG_G)) {
    for (let at = m.index + 2; at < m.index + m[0].length; at += 2) tags.add(at);
  }
  return tags;
}

/** Whether `ch` at UTF-16 offset `at` may not stand in a field of `kind`. */
function refused(ch: string, text: string, at: number, kind: HiddenCharKind, tags: Set<number>) {
  const cp = ch.codePointAt(0) ?? 0;
  // A surrogate here is a lone one: a pair comes as one character.
  if (cp >= 0xd800 && cp <= 0xdfff) return true;
  if (kind === "command") return COMMAND_REFUSED_RE.test(ch);
  if (CONTROL_RE.test(ch)) return !(kind === "text" && (ch === "\t" || ch === "\n" || ch === "\r"));
  if (!INVISIBLE_RE.test(ch) || tags.has(at)) return false;
  return refusedInvisible(ch, text, at, kind === "text");
}

/** The first character `text` may not hold as a field of `kind`, or null. */
export function findHiddenChar(text: string, kind: HiddenCharKind): HiddenChar | null {
  const tags = kind === "command" ? new Set<number>() : flagTags(text);
  let index = 0;
  let at = 0;
  for (const ch of text) {
    if (refused(ch, text, at, kind, tags)) return { codePoint: ch.codePointAt(0) ?? 0, index };
    index++;
    at += ch.length;
  }
  return null;
}

/**
 * `text` without the characters `findHiddenChar` would refuse in a field of `kind`, each
 * judged where it stands: for text shown to an engine that came from elsewhere, so a Persian
 * half-space or an emoji's joiner stays while a zero-width space or bidi override goes.
 */
export function stripHiddenChars(text: string, kind: HiddenCharKind): string {
  const tags = kind === "command" ? new Set<number>() : flagTags(text);
  let out = "";
  let at = 0;
  for (const ch of text) {
    if (!refused(ch, text, at, kind, tags)) out += ch;
    at += ch.length;
  }
  return out;
}

const NAMES = new Map<number, string>([
  [0x09, "tab"],
  [0x0a, "line feed"],
  [0x0d, "carriage return"],
  [0xad, "soft hyphen"],
  [0x34f, "combining grapheme joiner"],
  [0x61c, "arabic letter mark"],
  [0x115f, "hangul filler"],
  [0x1160, "hangul filler"],
  [0x180e, "mongolian vowel separator"],
  [0x200b, "zero width space"],
  [0x200c, "zero width non-joiner"],
  [0x200d, "zero width joiner"],
  [0x200e, "left-to-right mark"],
  [0x200f, "right-to-left mark"],
  [0x2028, "line separator"],
  [0x2029, "paragraph separator"],
  [0x202a, "left-to-right embedding"],
  [0x202b, "right-to-left embedding"],
  [0x202c, "pop directional formatting"],
  [0x202d, "left-to-right override"],
  [0x202e, "right-to-left override"],
  [0x2060, "word joiner"],
  [0x2066, "left-to-right isolate"],
  [0x2067, "right-to-left isolate"],
  [0x2068, "first strong isolate"],
  [0x2069, "pop directional isolate"],
  [0x2800, "blank braille pattern"],
  [0x3164, "hangul filler"],
  [0xfeff, "zero width no-break space"],
  [0xffa0, "hangul filler"],
  [0xe0001, "language tag"],
  [0xe007f, "cancel tag"],
]);

function nameOf(cp: number): string {
  const named = NAMES.get(cp);
  if (named) return named;
  if (cp >= 0xd800 && cp <= 0xdfff) return "lone surrogate";
  if (cp >= 0xfe00 && cp <= 0xfe0f) return `variation selector-${cp - 0xfe00 + 1}`;
  if (cp >= 0xe0100 && cp <= 0xe01ef) return `variation selector-${cp - 0xe0100 + 17}`;
  if (cp >= 0xe0020 && cp <= 0xe007e) return "tag character";
  if (cp >= 0x180b && cp <= 0x180f) return "mongolian variation selector";
  if (cp >= 0x2061 && cp <= 0x2064) return "invisible operator";
  if (cp >= 0xfff9 && cp <= 0xfffb) return "interlinear annotation";
  const ch = String.fromCodePoint(cp);
  if (CONTROL_RE.test(ch)) return "control character";
  if (PRIVATE_USE_RE.test(ch)) return "private-use character";
  return "format character";
}

/** "Remove the invisible character U+200B (zero width space) at position 14." */
export function hiddenCharMessage(hit: HiddenChar): string {
  const label = `U+${hit.codePoint.toString(16).toUpperCase().padStart(4, "0")}`;
  return `Remove the invisible character ${label} (${nameOf(hit.codePoint)}) at position ${hit.index + 1}.`;
}
