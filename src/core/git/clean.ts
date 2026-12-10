// Adapted from agetor (MIT). See THIRD_PARTY_NOTICES.md.
// Text from git and from GitHub, made safe to show and to log (docs/ARCHITECTURE.md,
// section 21): it may carry credentials in URLs and terminal control sequences.

const CREDENTIALS_IN_URL = /\b([a-z][a-z0-9+.-]*:\/\/)[^\s/@]+@/gi;
// Colour and cursor sequences (ESC "[" … final byte), removed whole so no "[31m" is left behind.
const ANSI = new RegExp(`${String.fromCharCode(27)}\\[[0-?]*[ -/]*[@-~]`, "g");
// Every control, format, private-use and unassigned character, but line breaks and tabs.
const INVISIBLE = /[^\P{C}\n\t]/gu;

/** Credentials masked, invisible characters removed, at most the last `maxLines`/`maxChars`. */
export function cleanOutput(text: string, maxLines: number, maxChars: number): string {
  const lines = text
    .replace(/\r\n?/g, "\n")
    .replace(CREDENTIALS_IN_URL, "$1***@")
    .replace(ANSI, "")
    .replace(INVISIBLE, "")
    .split("\n")
    .map((line) => line.trimEnd())
    .filter((line) => line !== "");
  const chars = [...lines.slice(-maxLines).join("\n")];
  return chars.length > maxChars ? `…${chars.slice(-(maxChars - 1)).join("")}` : chars.join("");
}

/** One line of at most `max` characters, cleaned like `cleanOutput`. */
export function cleanLine(text: string, max: number): string {
  const line = cleanOutput(text, Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY)
    .replace(/\s+/g, " ")
    .trim();
  const chars = [...line];
  return chars.length > max ? `${chars.slice(0, max - 1).join("")}…` : line;
}
