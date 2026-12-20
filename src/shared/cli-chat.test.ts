import { expect, test } from "bun:test";
import { parseCliChat } from "./cli-chat";
import { SUMMARY_MAX } from "./limits";

const id = crypto.randomUUID();
const jsonl = (...records: unknown[]) =>
  records.map((record) => JSON.stringify(record)).join("\r\n");
const meta = { type: "session_meta", payload: { id } };
const user = { type: "event_msg", payload: { type: "user_message", message: "Which tests?" } };

test("Codex includes only conversation events and drops tool and reasoning records", () => {
  const parsed = parseCliChat(
    jsonl(
      meta,
      user,
      { type: "response_item", payload: { type: "function_call_output", output: "secret" } },
      { type: "event_msg", payload: { type: "agent_reasoning", text: "secret" } },
      { type: "event_msg", payload: { type: "agent_message", message: "Run the API tests." } },
    ),
  );
  expect(parsed.chat).toEqual({
    source: "codex",
    sessionId: id,
    context: "User: Which tests?\n\nAssistant: Run the API tests.",
  });
  expect(parsed.truncated).toBe(false);
});

test("Claude uses visible text only and limits the editable excerpt", () => {
  const parsed = parseCliChat(
    jsonl(
      { type: "user", sessionId: id, message: { content: "x".repeat(SUMMARY_MAX) } },
      {
        type: "user",
        sessionId: id,
        message: { content: [{ type: "tool_result", content: "hidden" }] },
      },
      {
        type: "assistant",
        sessionId: id,
        message: {
          content: [
            { type: "thinking", thinking: "hidden" },
            { type: "text", text: "answer" },
          ],
        },
      },
      { type: "user", sessionId: id, isMeta: true, message: { content: "hidden" } },
      { type: "assistant", sessionId: id, isSidechain: true, message: { content: "hidden" } },
    ),
  );
  expect(parsed.chat.source).toBe("claude-code");
  expect(parsed.chat.context.length).toBeLessThanOrEqual(SUMMARY_MAX);
  expect(parsed.chat.context.endsWith("Assistant: answer")).toBe(true);
  expect(parsed.chat.context).not.toContain("hidden");
  expect(parsed.truncated).toBe(true);
});

test("invalid, empty, mixed and orphaned CLI transcripts never become prompts", () => {
  for (const text of [
    "",
    jsonl(meta),
    jsonl(user),
    `${jsonl(meta, user)}\nBAD`,
    jsonl(meta, user, { ...meta, payload: { id: crypto.randomUUID() } }),
    jsonl(meta, user, { type: "user", sessionId: id, message: { content: "other" } }),
  ])
    expect(() => parseCliChat(text)).toThrow();
});
