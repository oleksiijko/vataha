import { z } from "zod";
import type { ImportedChat } from "./contracts";
import { SUMMARY_MAX } from "./limits";

// Local JSONL transcripts can include large tool results, file contents and reasoning.
// Only visible user/assistant messages belong in an editable transfer.
export const CLI_CHAT_FILE_LIMIT = 16 * 1024 * 1024;
const recordSchema = z.object({
  type: z.string(),
  payload: z.unknown().optional(),
  sessionId: z.unknown().optional(),
  message: z.unknown().optional(),
  isSidechain: z.unknown().optional(),
  isMeta: z.unknown().optional(),
});
const metaSchema = z.object({ id: z.uuid() });
const eventSchema = z.object({
  type: z.enum(["user_message", "agent_message"]),
  message: z.string(),
});
const messageSchema = z.object({ content: z.union([z.string(), z.array(z.unknown())]) });
const textSchema = z.object({ type: z.literal("text"), text: z.string() });

export function parseCliChat(text: string): { chat: ImportedChat; truncated: boolean } {
  let identity: Pick<ImportedChat, "source" | "sessionId"> | undefined;
  const parts: string[] = [];
  for (const [line] of text.matchAll(/[^\n]+/g)) {
    if (!line.trim()) continue;
    let raw: unknown;
    try {
      raw = JSON.parse(line);
    } catch {
      throw new Error("The file contains invalid JSON. Choose a complete JSONL transcript.");
    }
    const parsed = recordSchema.safeParse(raw);
    if (!parsed.success) throw new Error("Choose a Claude Code or Codex JSONL transcript.");
    const row = parsed.data;
    if (row.type === "session_meta") {
      const meta = metaSchema.safeParse(row.payload);
      if (!meta.success || identity) throw new Error("Choose a single Codex session.");
      identity = { source: "codex", sessionId: meta.data.id };
    } else if (row.type === "event_msg") {
      const event = eventSchema.safeParse(row.payload);
      if (!event.success || !event.data.message.trim()) continue;
      if (identity?.source !== "codex")
        throw new Error("Missing Codex session header. Choose the complete file.");
      parts.push(
        `${event.data.type === "user_message" ? "User" : "Assistant"}: ${event.data.message.trim()}`,
      );
    } else if (row.type === "user" || row.type === "assistant") {
      if (row.isSidechain || row.isMeta) continue;
      const id = z.uuid().safeParse(row.sessionId);
      if (
        !id.success ||
        (identity && (identity.source !== "claude-code" || identity.sessionId !== id.data))
      )
        throw new Error("Choose a single Claude Code session.");
      identity = { source: "claude-code", sessionId: id.data };
      const message = messageSchema.safeParse(row.message);
      if (!message.success) continue;
      const { content } = message.data;
      const body =
        typeof content === "string"
          ? content
          : content
              .map((block) => textSchema.safeParse(block).data?.text)
              .filter(Boolean)
              .join("\n");
      if (body.trim()) parts.push(`${row.type === "user" ? "User" : "Assistant"}: ${body.trim()}`);
    }
  }
  if (!identity || !parts.length)
    throw new Error(
      "No conversation found. Choose a Claude Code or Codex JSONL file with messages.",
    );
  const all = parts.join("\n\n");
  // Do not split a Unicode surrogate pair at the left edge.
  const context = all.slice(-SUMMARY_MAX).replace(/^[\uDC00-\uDFFF]/u, "");
  return { chat: { ...identity, context }, truncated: context.length < all.length };
}
