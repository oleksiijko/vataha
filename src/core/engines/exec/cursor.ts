// Adapted from agetor (MIT). See THIRD_PARTY_NOTICES.md.
import { isRecord, outputText, str, textContent, toolKindFor } from "./common";
import type { ExecAdapter, ExecEvent, MapContext, TurnInput } from "./types";

/**
 * Cursor's tool-call payload has no documented shape; the envelope (`call_id`, `subtype`) is
 * the stable part. Name the call after a name-like field, else its single key.
 */
function toolName(call: unknown): string {
  if (!isRecord(call)) return "tool";
  return str(call.name) ?? str(call.tool) ?? str(call.tool_name) ?? Object.keys(call)[0] ?? "tool";
}

/** A completed call whose `result` (under the call's single key) reports an error. */
function toolFailed(call: unknown): boolean {
  if (!isRecord(call)) return false;
  const inner = Object.values(call).find(isRecord);
  const result = inner && isRecord(inner.result) ? inner.result : null;
  return result !== null && ("error" in result || "failure" in result || "rejected" in result);
}

export function cursorArgs(input: TurnInput): string[] {
  // The model id carries the effort (catalog.ts).
  const args = ["-p", "--output-format", "stream-json", "--model", input.model];
  // Tool calls are off in -p mode unless forced; without --force Cursor only proposes.
  if (input.autonomy === "free") args.push("--force", "--sandbox", "disabled");
  if (input.resume && input.sessionId) args.push("--resume", input.sessionId);
  // cursor-agent takes no prompt on stdin; after `--` a prompt starting with "-" is no flag.
  args.push("--", input.prompt);
  return args;
}

/** One line of `cursor-agent -p --output-format stream-json` output. */
export function mapCursorEvent(event: unknown, context: MapContext): ExecEvent[] {
  if (!isRecord(event)) return [];
  const session = str(event.session_id);
  const named: ExecEvent[] = session ? [{ type: "session", id: session }] : [];
  switch (event.type) {
    case "system":
    case "user":
      return named;
    case "assistant": {
      const message = isRecord(event.message) ? event.message : null;
      const blocks = Array.isArray(message?.content) ? message.content.filter(isRecord) : [];
      const text = blocks
        .flatMap((b) => (b.type === "text" && str(b.text) ? [b.text] : []))
        .join("");
      return text
        ? [...named, { type: "text", kind: "agent_message", messageId: null, text: String(text) }]
        : named;
    }
    case "tool_call": {
      const id = str(event.call_id);
      if (!id) return named;
      if (event.subtype === "started") {
        const name = toolName(event.tool_call);
        return [
          ...named,
          {
            type: "tool",
            tool: {
              toolCallId: id,
              title: name,
              toolKind: toolKindFor(name),
              status: "in_progress",
              input: event.tool_call,
            },
          },
        ];
      }
      if (event.subtype !== "completed") return named;
      return [
        ...named,
        {
          type: "tool",
          tool: {
            toolCallId: id,
            status: toolFailed(event.tool_call) ? "failed" : "completed",
            content: textContent(outputText(event.tool_call)),
          },
        },
      ];
    }
    case "result": {
      const text = str(event.result);
      const failed = event.is_error === true;
      // The result repeats the answer; show it only when nothing was streamed.
      const summary: ExecEvent[] =
        text && !failed && !context.textSeen
          ? [{ type: "text", kind: "agent_message", messageId: null, text }]
          : [];
      const done: ExecEvent = failed
        ? { type: "done", ok: false, message: text ?? "Cursor reported the turn as failed" }
        : { type: "done", ok: true };
      return [...named, ...summary, done];
    }
    default:
      return named;
  }
}

export const cursorAdapter: ExecAdapter = {
  id: "cursor",
  issuesSessionId: false,
  connections: "never",
  buildTurn: (input) => ({ args: cursorArgs(input), stdin: null, env: {} }),
  mapEvent: (event, context) => mapCursorEvent(event, context),
};
