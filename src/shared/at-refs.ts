// Adapted from agetor (MIT). See THIRD_PARTY_NOTICES.md.
/** Shared grammar for both the composer and engine dispatch. */
export interface AtToken {
  start: number;
  end: number;
  raw: string;
  path: string;
  isDirectory: boolean;
}
export const AT_TOKEN_MAX_LEN = 4096;
export const MAX_REFERENCE_FILES = 20_000;
export const MAX_REFERENCE_CHECKS = 100;
const TRAILING = /[.,;:!?)\]}>"']+$/;

export function findAtTokens(text: string): AtToken[] {
  const tokens: AtToken[] = [];
  for (let start = 0; start < text.length; start++) {
    if (text[start] !== "@" || (start > 0 && !/\s/.test(text[start - 1] ?? ""))) continue;
    const quoted = text[start + 1] === '"';
    let end = start + (quoted ? 2 : 1);
    const pathStart = end;
    while (
      end < text.length &&
      (quoted ? !/["\r\n]/.test(text[end] ?? "") : !/\s/.test(text[end] ?? ""))
    )
      end++;
    if (quoted && text[end] !== '"') continue;
    const path = quoted
      ? text.slice(pathStart, end)
      : text.slice(pathStart, end).replace(TRAILING, "");
    if (!path || path.length > AT_TOKEN_MAX_LEN) continue;
    const tokenEnd = start + path.length + (quoted ? 3 : 1);
    tokens.push({
      start,
      end: tokenEnd,
      raw: text.slice(start, tokenEnd),
      path,
      isDirectory: path.endsWith("/"),
    });
    start = tokenEnd - 1;
  }
  return tokens;
}

export function findActiveAtQuery(text: string, caret: number) {
  const before = text.slice(0, caret);
  const match = /(^|\s)@(?:"([^"\r\n]*)|([^\s"]*))$/.exec(before);
  if (!match) return null;
  return {
    start: match.index + (match[1]?.length ?? 0),
    end: caret,
    query: match[2] ?? match[3] ?? "",
    quoted: match[2] !== undefined,
  };
}

export function formatAtToken(path: string): string {
  return /\s/.test(path) || TRAILING.test(path) ? `@"${path}"` : `@${path}`;
}

export function expandAtTokens(
  text: string,
  resolve: (path: string, directory: boolean) => string | null,
): string {
  let expanded = text;
  for (const token of findAtTokens(text).reverse()) {
    const replacement = resolve(token.path, token.isDirectory);
    if (replacement !== null)
      expanded = expanded.slice(0, token.start) + replacement + expanded.slice(token.end);
  }
  return expanded;
}

/** Use the same conservative path grammar on every OS, including Windows drive/UNC paths. */
export function isSafeReference(path: string): boolean {
  return (
    path.length > 0 &&
    // biome-ignore lint/suspicious/noControlCharactersInRegex: reject control characters at the path boundary
    !/^[\\/]|[\\:\x00-\x1f\x7f"]/.test(path) &&
    !path.split("/").some((part) => part === ".." || part === ".")
  );
}

/** Quoted external text must never attach files through the composer's @ grammar. */
export function neutralizeReferences(text: string): string {
  return text.replace(/(^|\s)@/gu, "$1＠");
}
