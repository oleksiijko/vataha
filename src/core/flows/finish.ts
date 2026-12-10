// Adapted from agetor (MIT). See THIRD_PARTY_NOTICES.md.
//
// A block's result (docs/ARCHITECTURE.md, section 10): the `finish` tool's input, or the
// `<finish>{json}</finish>` block an engine without MCP ends its final message with.

import { type FinishInput, type FinishResult, finishInputSchema } from "@shared/contracts";
import { FINISH_BLOCK_MAX_BYTES, FINISH_SCAN_MAX_BYTES } from "@shared/limits";

// The tags in any letter case, matched in the text itself: lower-casing a copy first can
// change its length ("İ" becomes two characters), so its indices would not fit the text.
const OPEN = /<finish>/gi;
const CLOSE = /<\/finish>/gi;

/** Where the last match of `tag` that ends at or before `end` starts, or -1. One pass. */
function lastTag(text: string, tag: RegExp, end: number): number {
  tag.lastIndex = 0;
  let last = -1;
  for (let m = tag.exec(text); m !== null && m.index + m[0].length <= end; m = tag.exec(text)) {
    last = m.index;
  }
  return last;
}

export const toResult = (input: FinishInput): FinishResult => ({
  summary: input.summary,
  outcome: input.outcome ?? null,
  next: input.next ?? null,
  verdict: input.verdict ?? null,
  data: input.data ?? null,
});

/** The end of `text`, at most `maxBytes` of UTF-8, never cut inside a character. */
function tailBytes(text: string, maxBytes: number): string {
  if (text.length <= maxBytes / 4) return text;
  const bytes = Buffer.from(text, "utf8");
  if (bytes.length <= maxBytes) return text;
  return bytes
    .subarray(bytes.length - maxBytes)
    .toString("utf8")
    .replace(/^�+/, "");
}

/** Drops a Markdown code fence around the JSON, the way models often wrap it. */
function unfence(body: string): string {
  const trimmed = body.trim();
  if (!trimmed.startsWith("```")) return trimmed;
  const firstBreak = trimmed.indexOf("\n");
  const end = trimmed.lastIndexOf("```");
  if (firstBreak === -1 || end <= firstBreak) return trimmed;
  return trimmed.slice(firstBreak + 1, end).trim();
}

export type ParsedFinish = { ok: true; input: FinishInput } | { ok: false; error: string } | null;

/**
 * The last complete `<finish>…</finish>` block in the end of `text`: null when there is
 * none, an error when it is too large or not a valid result. Two forward scans, so the cost
 * is linear in the text whatever it contains.
 */
export function parseFinishText(text: string): ParsedFinish {
  const tail = tailBytes(text, FINISH_SCAN_MAX_BYTES);
  const close = lastTag(tail, CLOSE, tail.length);
  if (close === -1) return null;
  const open = lastTag(tail, OPEN, close);
  if (open === -1) return null;
  const body = tail.slice(open + "<finish>".length, close);
  if (Buffer.byteLength(body, "utf8") > FINISH_BLOCK_MAX_BYTES) {
    return { ok: false, error: `the finish block is larger than ${FINISH_BLOCK_MAX_BYTES} bytes` };
  }
  let json: unknown;
  try {
    json = JSON.parse(unfence(body));
  } catch (error) {
    return {
      ok: false,
      error: `the finish block is not JSON: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
  const parsed = finishInputSchema.safeParse(json);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return {
      ok: false,
      error: `the finish block is not a valid result: ${issue ? `${issue.path.join(".") || "result"}: ${issue.message}` : "invalid"}`,
    };
  }
  return { ok: true, input: parsed.data };
}
