import { describe, expect, test } from "bun:test";
import type { Item, ItemKind, ItemOfKind, Task } from "@shared/contracts";
import { CONTINUE_PROMPT, checkFixPrompt, commandNotice } from "../../../core/tasks/text";
import {
  buildBlocks,
  checkRounds,
  checksCouldNotRun,
  forwardAction,
  latestPlan,
  noticeNextStep,
  noticeOffers,
  parseCommandNotice,
  pendingRequests,
  queueState,
  shortDuration,
  streamingItemId,
  toolCommand,
  workSummary,
} from "./transcript";

let seq = 0;
function item<K extends ItemKind>(
  kind: K,
  fields: Omit<
    ItemOfKind<K>,
    "id" | "sessionId" | "turnId" | "seq" | "createdAt" | "updatedAt" | "kind"
  >,
  at = 1_000 + seq * 1_000,
): ItemOfKind<K> {
  seq += 1;
  return {
    id: `item${String(seq).padStart(8, "0")}`,
    sessionId: "session00001",
    turnId: "turn00000001",
    seq,
    createdAt: at,
    updatedAt: at,
    kind,
    ...fields,
  } as ItemOfKind<K>;
}

const tool = (
  toolKind: ItemOfKind<"tool_call">["toolKind"],
  extra: Partial<ItemOfKind<"tool_call">> = {},
) =>
  item("tool_call", {
    toolCallId: `call-${seq}`,
    title: `${toolKind} something`,
    toolKind,
    status: "completed",
    content: [],
    locations: [],
    ...extra,
  });

const working: Pick<Task, "status" | "attention"> = { status: "working", attention: null };
const idle: Pick<Task, "status" | "attention"> = { status: "review", attention: null };

describe("queueState", () => {
  const queued = item("user_message", { text: "also do this", queued: true });

  test("a queued message waits for the running turn", () => {
    expect(queueState(queued, working)).toBe("queued");
    expect(
      queueState(queued, { status: "needs_you", attention: { kind: "permission", detail: "" } }),
    ).toBe("queued");
  });

  test("with no turn running the session holds it until the next message", () => {
    expect(queueState(queued, idle)).toBe("held");
    expect(
      queueState(queued, { status: "needs_you", attention: { kind: "interrupted", detail: "" } }),
    ).toBe("held");
  });

  test("a sent message has no queue state", () => {
    expect(queueState(item("user_message", { text: "hi", queued: false }), working)).toBeNull();
  });
});

describe("buildBlocks", () => {
  test("setup outcomes are system lines, never user bubbles or protocol text", () => {
    const outcome = item("user_message", {
      text: "The plan was answered. task task00000001 created",
      origin: "outcome",
      queued: false,
    });
    expect(buildBlocks([outcome], idle, null)).toEqual([
      { kind: "outcome", key: outcome.id, item: outcome },
    ]);
  });

  test("consecutive thoughts and tool calls fold into one work group", () => {
    const items: Item[] = [
      item("user_message", { text: "fix it", queued: false }),
      item("agent_thought", { text: "let me look" }),
      tool("read"),
      tool("read"),
      tool("edit"),
      item("agent_message", { text: "Done." }),
      tool("execute"),
    ];
    const blocks = buildBlocks(items, idle, null);
    expect(blocks.map((b) => b.kind)).toEqual(["user", "work", "text", "work"]);
    const work = blocks[1];
    expect(work?.kind === "work" && work.entries.length).toBe(4);
  });

  test("a permission joins its tool's row and stands alone only without it", () => {
    const call = tool("execute", { toolCallId: "call-x", status: "pending" });
    const permission = item("permission", {
      requestId: "req1",
      toolCallId: "call-x",
      options: [{ id: "a", name: "Allow", kind: "allow_once" }],
      status: "pending",
      selectedOptionId: null,
    });
    const blocks = buildBlocks([call, permission], working, null);
    expect(blocks).toHaveLength(1);
    const work = blocks[0];
    expect(
      work?.kind === "work" && work.entries[0]?.kind === "tool" && work.entries[0].permission,
    ).toBe(permission);

    const orphan = buildBlocks([permission], working, null);
    expect(orphan.map((b) => b.kind)).toEqual(["permission"]);
  });

  test("the core's own messages read as what they are", () => {
    const fix = checkFixPrompt(
      "bun test",
      { exitCode: 1, outputTail: "1 fail", timedOut: false },
      60_000,
      "abcd1234",
    );
    const blocks = buildBlocks(
      [
        item("user_message", { text: fix, queued: false }),
        item("user_message", { text: CONTINUE_PROMPT, queued: false }),
      ],
      idle,
      null,
    );
    expect(blocks.map((b) => b.kind)).toEqual(["check_sent", "continued"]);
    const sent = blocks[0];
    expect(sent?.kind === "check_sent" && sent.check).toMatchObject({
      command: "bun test",
      result: "failed",
      exitCode: "1",
      output: "1 fail",
      sentToAgent: true,
    });
  });

  test("check and setup notices are recognised; other notices stay notices", () => {
    const blocks = buildBlocks(
      [
        item("notice", {
          level: "info",
          text: commandNotice(
            "check",
            "bun test",
            { exitCode: 0, outputTail: "", timedOut: false },
            1,
          ),
        }),
        item("notice", {
          level: "warning",
          text: commandNotice(
            "setup",
            "bun install",
            { exitCode: 2, outputTail: "boom", timedOut: false },
            1,
          ),
        }),
        item("notice", { level: "info", text: "Answered automatically: Allow" }),
      ],
      idle,
      null,
    );
    expect(blocks.map((b) => b.kind)).toEqual(["check", "setup", "notice"]);
  });

  test("a queued message carries its state", () => {
    const blocks = buildBlocks([item("user_message", { text: "next", queued: true })], idle, null);
    expect(blocks[0]?.kind === "user" && blocks[0].queue).toBe("held");
  });
});

describe("checks", () => {
  test("rounds come from notices and fix turns in order", () => {
    const items: Item[] = [
      item("notice", {
        level: "warning",
        text: commandNotice(
          "check",
          "bun test",
          { exitCode: 1, outputTail: "2 fail", timedOut: false },
          1,
        ),
      }),
      item("user_message", {
        text: checkFixPrompt(
          "bun test",
          { exitCode: 1, outputTail: "2 fail", timedOut: false },
          1,
          "00ff00ff",
        ),
        queued: false,
      }),
      item("notice", {
        level: "info",
        text: commandNotice(
          "check",
          "bun test",
          { exitCode: 0, outputTail: "all pass", timedOut: false },
          1,
        ),
      }),
      item("notice", {
        level: "warning",
        text: commandNotice(
          "check",
          "bun test",
          { exitCode: null, outputTail: "", timedOut: true },
          300_000,
        ),
      }),
      item("notice", { level: "error", text: "The check command could not run: bun not found" }),
    ];
    expect(checkRounds(items).map((r) => [r.result, r.exitCode, r.output, r.sentToAgent])).toEqual([
      ["failed", "1", "2 fail", false],
      ["failed", "1", "2 fail", true],
      ["passed", null, "all pass", false],
      ["timed_out", null, "", false],
      ["could_not_run", null, "bun not found", false],
    ]);
  });

  test("parseCommandNotice reads a timed-out setup command", () => {
    expect(
      parseCommandNotice(
        commandNotice(
          "setup",
          "bun i",
          { exitCode: null, outputTail: "slow", timedOut: true },
          120_000,
        ),
      ),
    ).toEqual({
      label: "setup",
      command: "bun i",
      result: "timed_out",
      exitCode: null,
      output: "slow",
    });
  });

  test("checksCouldNotRun reads the attention detail", () => {
    expect(
      checksCouldNotRun({
        status: "needs_you",
        attention: { kind: "failed", detail: "Checks could not run: no shell" },
      }),
    ).toBe("no shell");
    expect(
      checksCouldNotRun({
        status: "needs_you",
        attention: { kind: "failed", detail: "The turn failed: x" },
      }),
    ).toBeNull();
    expect(checksCouldNotRun(idle)).toBeNull();
  });
});

describe("streamingItemId", () => {
  test("the newest text while a turn runs, looking past queued messages", () => {
    const text = item("agent_message", { text: "Working on" });
    const queued = item("user_message", { text: "later", queued: true });
    expect(streamingItemId([text, queued], working)).toBe(text.id);
    expect(streamingItemId([text, queued], idle)).toBeNull();
    expect(streamingItemId([text, tool("read")], working)).toBeNull();
  });
});

describe("workSummary", () => {
  test("one line for a burst of work", () => {
    const thought = item("agent_thought", { text: "hm" }, 0);
    const done = { ...thought, updatedAt: 12_000 };
    const entries = [
      { kind: "thought" as const, item: done, streaming: false },
      ...[
        tool("read"),
        tool("read"),
        tool("edit"),
        tool("execute"),
        tool("execute"),
        tool("execute"),
      ].map((t) => ({ kind: "tool" as const, item: t, permission: null })),
    ];
    expect(workSummary(entries, 0)).toBe(
      "Thought for 12s · read 2 files · edited 1 file · ran 3 commands",
    );
  });

  test("durations", () => {
    expect(shortDuration(400)).toBe("1s");
    expect(shortDuration(65_000)).toBe("1m 5s");
    expect(shortDuration(120_000)).toBe("2m");
    expect(shortDuration(3_780_000)).toBe("1h 3m");
  });
});

describe("requests and plan", () => {
  test("pending requests and the latest plan", () => {
    const answered = item("question", {
      requestId: "q1",
      text: "?",
      options: [],
      status: "answered",
      answer: "A",
      agentWaiting: true,
    });
    const pending = item("question", {
      requestId: "q2",
      text: "?",
      options: ["A"],
      status: "pending",
      answer: null,
      agentWaiting: true,
    });
    const first = item("plan", { entries: [{ content: "a", status: "completed" }] });
    const second = item("plan", { entries: [{ content: "b", status: "pending" }] });
    expect(pendingRequests([answered, pending])).toEqual([pending]);
    expect(latestPlan([first, pending, second])).toBe(second);
  });

  test("delivery review takes precedence over ordinary questions without reordering them", () => {
    const question = item("question", {
      requestId: "q1",
      text: "Agent question",
      options: [],
      status: "pending",
      answer: null,
      agentWaiting: false,
    });
    const delivery = item("question", {
      requestId: "q2",
      text: "Saved input",
      options: ["Resend message", "Discard message"],
      status: "pending",
      answer: null,
      agentWaiting: false,
      purpose: "delivery_review",
    });
    const later = { ...question, id: "itm000000003", requestId: "q3" };
    const items = [question, delivery, later];
    expect(pendingRequests(items)).toEqual([delivery, question, later]);
    expect(items).toEqual([question, delivery, later]);
  });

  test("toolCommand reads a command from the input", () => {
    expect(toolCommand(tool("execute", { input: { command: "bun test" } }))).toBe("bun test");
    expect(toolCommand(tool("execute", { input: { command: ["git", "status"] } }))).toBe(
      "git status",
    );
    expect(toolCommand(tool("execute", { input: "x" }))).toBeNull();
  });
});

describe("forwardAction", () => {
  const base = { kind: "single", agentId: "agent0000001", roomId: null, archivedAt: null } as const;
  test("follows the status table", () => {
    expect(forwardAction({ ...base, status: "todo", attention: null })?.label).toBe("Start");
    expect(forwardAction({ ...base, status: "working", attention: null })?.label).toBe("Stop");
    expect(forwardAction({ ...base, status: "review", attention: null })?.label).toBe("Mark done");
    expect(forwardAction({ ...base, status: "done", attention: null })).toBeNull();
    expect(
      forwardAction({ ...base, status: "needs_you", attention: { kind: "failed", detail: "" } })
        ?.action,
    ).toBe("continue");
    expect(
      forwardAction({ ...base, status: "needs_you", attention: { kind: "question", detail: "" } }),
    ).toBeNull();
    expect(
      forwardAction({
        ...base,
        roomId: "room00000001",
        status: "needs_you",
        attention: { kind: "room_paused", detail: "" },
      })?.action,
    ).toBe("resume-room");
  });

  test("says why it cannot run, and an archived task has none", () => {
    expect(
      forwardAction({ ...base, kind: "flow", status: "todo", attention: null })?.disabledReason,
    ).toBeDefined();
    expect(
      forwardAction({ ...base, agentId: null, status: "todo", attention: null })?.disabledReason,
    ).toBe("Choose an agent first.");
    expect(forwardAction({ ...base, archivedAt: 1, status: "review", attention: null })).toBeNull();
  });
});

describe("noticeNextStep", () => {
  const both = { continue: true, send: true };
  const sendOnly = { continue: false, send: true };
  const none = { continue: false, send: false };

  test("a warning suggests nothing", () => {
    const text = 'The engine does not offer the model "x"; it uses its default.';
    expect(noticeNextStep(text, "warning", both)).toBeNull();
  });

  test("Continue is suggested only while the task offers it", () => {
    expect(noticeNextStep("Something broke.", "error", both)).toBe(
      "Continue the task to try again.",
    );
    expect(noticeNextStep("Something broke.", "error", sendOnly)).toBeNull();
    expect(noticeNextStep("The turn failed: boom", "error", sendOnly)).toBe(
      "Send a message that changes the approach.",
    );
    expect(noticeNextStep("The turn failed: boom", "error", none)).toBeNull();
    expect(noticeNextStep("The engine refused the request.", "error", sendOnly)).toBe(
      "Send a message that rephrases the request.",
    );
  });

  test("the task's state says what is offered", () => {
    const base = {
      kind: "single",
      agentId: "agent0000001",
      roomId: null,
      archivedAt: null,
    } as const;
    const failed = {
      ...base,
      status: "needs_you",
      attention: { kind: "failed", detail: "x" },
    } as const;
    expect(noticeOffers(failed)).toEqual(both);
    expect(noticeOffers({ ...base, status: "review", attention: null })).toEqual(sendOnly);
    expect(noticeOffers({ ...failed, archivedAt: 1 })).toEqual(none);
  });
});
