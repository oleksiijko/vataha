/**
 * "@handle" in the composer and in shown messages. The patterns follow the core's own
 * (src/core/rooms/rooms.ts): a mention starts at the beginning of the text or after a
 * character that cannot be part of a handle or an address, so "a@b.c" names nobody.
 */

const MENTION = /(?<![\p{L}\p{N}_@.-])@([\p{L}\p{N}_-]{1,40})/gu;
/** The mention being typed: "@" and up to 40 handle characters, ending at the caret. */
const TYPING = /(?<![\p{L}\p{N}_@.-])@([\p{L}\p{N}_-]{0,40})$/u;
const HANDLE_RUN = /^[\p{L}\p{N}_-]*/u;

/** How the core compares handles: NFKC, case-insensitive. */
export function casefold(handle: string): string {
  return handle.normalize("NFKC").toLowerCase();
}

export type ActiveMention = { start: number; query: string };

/** The "@…" the caret sits in, or null when the caret is not inside a mention. */
export function activeMention(text: string, caret: number): ActiveMention | null {
  const match = TYPING.exec(text.slice(0, caret));
  if (!match) return null;
  return { start: match.index, query: match[1] ?? "" };
}

export type MentionCandidate = { handle: string; name: string };

/**
 * Members whose handle (or name) fits what was typed: the handle that is exactly the query
 * first, then handles starting with it, shortest first, then handles or names containing it.
 * Ties keep join order. An empty query lists everyone in join order.
 */
export function matchMentions<T extends MentionCandidate>(
  candidates: readonly T[],
  query: string,
  limit = 8,
): T[] {
  const wanted = casefold(query);
  const starts: { candidate: T; length: number }[] = [];
  const contains: T[] = [];
  for (const candidate of candidates) {
    const handle = casefold(candidate.handle);
    if (handle.startsWith(wanted)) starts.push({ candidate, length: handle.length });
    else if (handle.includes(wanted) || casefold(candidate.name).includes(wanted)) {
      contains.push(candidate);
    }
  }
  // An exact match is the shortest prefix; the sort is stable, so ties keep join order.
  // Nothing typed yet ranks nobody: everyone in join order.
  if (wanted !== "") starts.sort((a, b) => a.length - b.length);
  return [...starts.map((s) => s.candidate), ...contains].slice(0, limit);
}

/**
 * Replaces the mention being typed (and the rest of its word after the caret) with
 * "@handle ", and puts the caret after the space.
 */
export function insertMention(
  text: string,
  mention: ActiveMention,
  caret: number,
  handle: string,
): { text: string; caret: number } {
  const end = caret + (HANDLE_RUN.exec(text.slice(caret))?.[0].length ?? 0);
  const tail = text.slice(end);
  const inserted = `@${handle}${tail.startsWith(" ") ? "" : " "}`;
  return {
    text: text.slice(0, mention.start) + inserted + tail,
    caret: mention.start + inserted.length + (tail.startsWith(" ") ? 1 : 0),
  };
}

export type TextSegment = { text: string; mention?: { taskId: string; handle: string } };

/**
 * Splits a message into plain text and mentions of members, for highlighting. `handles`
 * maps task id → handle; an "@word" that is no member's handle stays plain text.
 */
export function mentionSegments(text: string, handles: ReadonlyMap<string, string>): TextSegment[] {
  const byHandle = new Map([...handles].map(([taskId, handle]) => [casefold(handle), taskId]));
  const segments: TextSegment[] = [];
  let cursor = 0;
  for (const match of text.matchAll(MENTION)) {
    const word = match[1] ?? "";
    const taskId = byHandle.get(casefold(word));
    if (taskId === undefined) continue;
    if (match.index > cursor) segments.push({ text: text.slice(cursor, match.index) });
    const handle = handles.get(taskId) ?? word;
    segments.push({ text: match[0], mention: { taskId, handle } });
    cursor = match.index + match[0].length;
  }
  if (cursor < text.length) segments.push({ text: text.slice(cursor) });
  return segments;
}
