// Adapted from agetor (MIT). See THIRD_PARTY_NOTICES.md.
import type { Usage } from "@shared/contracts";
import { errorText, isRecord, num, outputText, str, textContent, toolKindFor } from "./common";
import type { ExecAdapter, ExecEvent, MapContext, TurnInput } from "./types";

export function antigravityArgs(input: TurnInput): string[] {
  // The model id carries the effort (`gemini-…-high`), so no --effort.
  const args = ["--output-format", "stream-json", "--model", input.model];
  // "Ask first" is plan mode: read-only, and headless it refuses what it would have asked.
  if (input.autonomy === "free") args.push("--dangerously-skip-permissions");
  else args.push("--mode", "plan");
  if (input.resume && input.sessionId) args.push("--conversation", input.sessionId);
  // The prompt is -p's value, which agy takes whole even when it starts with "-"; no `--`,
  // which agy would take as the prompt itself.
  args.push("-p", input.prompt);
  return args;
}

function antigravityUsage(value: unknown): Usage | null {
  if (!isRecord(value)) return null;
  const input = num(value.input_tokens) ?? 0;
  const output = num(value.output_tokens) ?? 0;
  const thinking = num(value.thinking_tokens) ?? 0;
  if (input === 0 && output === 0 && thinking === 0) return null;
  const usage: Usage = {
    inputTokens: input,
    outputTokens: output + thinking,
    totalTokens: input + output + thinking,
  };
  if (thinking > 0) usage.thoughtTokens = thinking;
  const cached = num(value.cache_read_tokens);
  if (cached !== null) usage.cachedReadTokens = cached;
  return usage;
}

/** One line of `agy --output-format stream-json` output. */
export function mapAntigravityEvent(event: unknown, context: MapContext): ExecEvent[] {
  if (!isRecord(event)) return [];
  const conversation = str(event.conversation_id);
  const named: ExecEvent[] = conversation ? [{ type: "session", id: conversation }] : [];
  switch (event.event) {
    case "init":
      return named;
    case "step_update": {
      const step = isRecord(event.step_update) ? event.step_update : null;
      if (!step) return named;
      if (step.step_type === "agent_response") {
        const text = str(step.text_delta);
        return text
          ? [...named, { type: "text", kind: "agent_message", messageId: null, text }]
          : named;
      }
      if (step.step_type !== "tool") return named;
      const index = num(step.step_index);
      if (index === null) return named;
      const info = isRecord(step.tool_info) ? step.tool_info : {};
      const name = str(step.tool_name) ?? str(info.name) ?? "tool";
      const toolCallId = `step_${index}`;
      if (step.state === "ACTIVE") {
        return [
          ...named,
          {
            type: "tool",
            tool: {
              toolCallId,
              title: name,
              toolKind: toolKindFor(name),
              status: "in_progress",
              input: info.parameters,
            },
          },
        ];
      }
      if (step.state !== "DONE") return named;
      const error = errorText(info.error);
      return [
        ...named,
        {
          type: "tool",
          tool: {
            toolCallId,
            title: name,
            status: error ? "failed" : "completed",
            content: textContent(error ?? outputText(info.output)),
          },
        },
      ];
    }
    case "result": {
      const result = isRecord(event.result) ? event.result : {};
      const id = str(result.conversation_id);
      const head: ExecEvent[] = id && id !== conversation ? [{ type: "session", id }] : named;
      const usage = antigravityUsage(result.usage);
      if (usage) head.push({ type: "usage", usage });
      if (result.status === "SUCCESS") {
        const response = typeof result.response === "string" ? str(result.response.trim()) : null;
        // The response repeats the streamed answer; show it only when nothing was streamed.
        if (response && !context.textSeen) {
          head.push({ type: "text", kind: "agent_message", messageId: null, text: response });
        }
        return [...head, { type: "done", ok: true }];
      }
      const message =
        errorText(result.error) ??
        errorText(result.stderr) ??
        `Antigravity ended the turn with status "${String(result.status)}"`;
      return [...head, { type: "done", ok: false, message }];
    }
    case "error": {
      const message = errorText(event.error) ?? errorText(event.message);
      return message ? [...named, { type: "error", message }] : named;
    }
    default:
      return named;
  }
}

export const antigravityAdapter: ExecAdapter = {
  id: "antigravity",
  issuesSessionId: false,
  connections: "never",
  buildTurn: (input) => ({ args: antigravityArgs(input), stdin: null, env: {} }),
  mapEvent: (event, context) => mapAntigravityEvent(event, context),
};
