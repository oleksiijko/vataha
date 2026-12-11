// Adapted from agetor (MIT). See THIRD_PARTY_NOTICES.md.
// Text from git and from GitHub, made safe to show and to log (docs/ARCHITECTURE.md,
// section 21): it may carry credentials in URLs and terminal control sequences.

// A URL up to whitespace or a quote; in it, userinfo up to the last "@" before the path, and
// everything from "?" or "#" on (a query string may carry a token, as `access_token=`).
const URL_IN_TEXT = /\b[a-z][a-z0-9+.-]*:\/\/[^\s'"<>`]+/gi;
const USERINFO = /^([a-z][a-z0-9+.-]*:\/\/)[^/?#]*@/i;
const QUERY = /([?#]).*$/;
// Colour and cursor sequences (ESC "[" … final byte), removed whole so no "[31m" is left behind.
const ANSI = new RegExp(`${String.fromCharCode(27)}\\[[0-?]*[ -/]*[@-~]`, "g");
// Every control, format, private-use and unassigned character, but line breaks and tabs.
const INVISIBLE = /[^\P{C}\n\t]/gu;

/** Credentials and query strings in URLs masked, invisible characters removed, at most the last `maxLines`/`maxChars`. */
export function cleanOutput(text: string, maxLines: number, maxChars: number): string {
  const lines = text
    .replace(/\r\n?/g, "\n")
    .replace(URL_IN_TEXT, (url) => url.replace(USERINFO, "$1***@").replace(QUERY, "$1***"))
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
