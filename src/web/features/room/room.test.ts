import { describe, expect, test } from "bun:test";
import type { RoomMessage, RoomWithMembers } from "@shared/contracts";
import { sampleState } from "@/app/preview/sample-data";
import { liveSummary } from "@/features/rooms/room-list";
import { mergeNewestPage, mergeOlderPage, upsertMessages } from "@/lib/room-messages";
import { buildDirectory, senderName } from "./members";
import { activeMention, insertMention, matchMentions, mentionSegments } from "./mentions";
import { GROUP_GAP_MS, groupMessages, isPauseNotice, namedMembers, pausedItself } from "./messages";

const NOW = new Date(2026, 11, 10, 15, 0).getTime();
const MINUTE = 60_000;

function message(id: number, patch: Partial<RoomMessage> = {}): RoomMessage {
  return {
    id,
    roomId: "rom000000001",
    sender: "user",
    senderTaskId: null,
    text: `message ${id}`,
    mentions: [],
    depth: 0,
    createdAt: NOW - (100 - id) * MINUTE,
    ...patch,
  };
}

function room(patch: Partial<RoomWithMembers> = {}): RoomWithMembers {
  return {
    revision: 1,
    id: "rom000000001",
    name: "API change",
    paused: false,
    pauseReason: null,
    pauseKind: null,
    createdAt: NOW - 1000 * MINUTE,
    members: [
      {
        roomId: "rom000000001",
        taskId: "tsk000000001",
        handle: "ada",
        joinedAt: NOW,
        lastReadMessageId: 0,
      },
      {
        roomId: "rom000000001",
        taskId: "tsk000000002",
        handle: "bea-2",
        joinedAt: NOW,
        lastReadMessageId: 0,
      },
    ],
    ...patch,
  };
}

describe("activeMention", () => {
  test("finds the mention the caret is in", () => {
    expect(activeMention("hello @ad", 9)).toEqual({ start: 6, query: "ad" });
    expect(activeMention("@", 1)).toEqual({ start: 0, query: "" });
    expect(activeMention("hi\n@bea-", 8)).toEqual({ start: 3, query: "bea-" });
  });

  test("ignores addresses, words after the mention and a caret before it", () => {
    expect(activeMention("mail me@host", 12)).toBeNull();
    expect(activeMention("@ada done", 9)).toBeNull();
    expect(activeMention("say @ada", 4)).toBeNull();
    expect(activeMention("a.@b", 4)).toBeNull();
  });
});

describe("matchMentions", () => {
  const members = [
    { handle: "ada", name: "Ada" },
    { handle: "bea", name: "Bea Lovelace" },
    { handle: "cada", name: "Cada" },
  ];

  test("puts handles that start with the query first", () => {
    expect(matchMentions(members, "ad").map((m) => m.handle)).toEqual(["ada", "cada"]);
  });

  test("an exact handle comes first, then prefixes shortest first, then join order", () => {
    const crew = [
      { handle: "Adam", name: "Adam" },
      { handle: "Adalind", name: "Adalind" },
      { handle: "Ada", name: "Ada" },
      { handle: "Adar", name: "Adar" },
    ];
    expect(matchMentions(crew, "ada").map((m) => m.handle)).toEqual([
      "Ada",
      "Adam",
      "Adar",
      "Adalind",
    ]);
    expect(matchMentions(crew, "Ad").map((m) => m.handle)).toEqual([
      "Ada",
      "Adam",
      "Adar",
      "Adalind",
    ]);
    expect(matchMentions(crew, "").map((m) => m.handle)).toEqual([
      "Adam",
      "Adalind",
      "Ada",
      "Adar",
    ]);
  });

  test("ranks non-Latin handles the same way", () => {
    const crew = [
      { handle: "Олександр", name: "Олександр" },
      { handle: "Олег", name: "Олег" },
      { handle: "оле", name: "Оле" },
    ];
    expect(matchMentions(crew, "ОЛЕ").map((m) => m.handle)).toEqual(["оле", "Олег", "Олександр"]);
  });

  test("matches names too, ignores case, and lists everyone for an empty query", () => {
    expect(matchMentions(members, "LOVE").map((m) => m.handle)).toEqual(["bea"]);
    expect(matchMentions(members, "")).toHaveLength(3);
    expect(matchMentions(members, "", 2)).toHaveLength(2);
    expect(matchMentions(members, "zz")).toEqual([]);
  });
});

describe("insertMention", () => {
  test("replaces the typed part and adds a space", () => {
    const text = "ask @a";
    const mention = activeMention(text, text.length);
    if (!mention) throw new Error("no mention");
    expect(insertMention(text, mention, text.length, "ada")).toEqual({
      text: "ask @ada ",
      caret: 9,
    });
  });

  test("replaces the rest of the word after the caret and keeps an existing space", () => {
    const text = "@adx please";
    const mention = activeMention(text, 2);
    if (!mention) throw new Error("no mention");
    expect(insertMention(text, mention, 2, "ada")).toEqual({ text: "@ada please", caret: 5 });
  });
});

describe("mentionSegments", () => {
  const handles = new Map([
    ["tsk000000001", "ada"],
    ["tsk000000002", "Bea-2"],
  ]);

  test("splits out members' mentions, case-insensitively", () => {
    expect(mentionSegments("@ADA, look at @bea-2.", handles)).toEqual([
      { text: "@ADA", mention: { taskId: "tsk000000001", handle: "ada" } },
      { text: ", look at " },
      { text: "@bea-2", mention: { taskId: "tsk000000002", handle: "Bea-2" } },
      { text: "." },
    ]);
  });

  test("leaves unknown names and addresses as text", () => {
    expect(mentionSegments("ping @zed or me@ada.dev", handles)).toEqual([
      { text: "ping @zed or me@ada.dev" },
    ]);
    expect(mentionSegments("", handles)).toEqual([]);
  });
});

describe("groupMessages", () => {
  test("messages from agents whose tasks are gone are never grouped together", () => {
    // The core clears a deleted task's id from its messages.
    const blocks = groupMessages(
      [
        message(1, { sender: "agent", senderTaskId: null }),
        message(2, { sender: "agent", senderTaskId: null }),
      ],
      NOW,
    ).filter((block) => block.kind === "group");
    expect(blocks).toHaveLength(2);
    const gone = message(3, { sender: "agent", senderTaskId: null });
    expect(senderName(gone, buildDirectory(null, [], []))).toBe("A removed agent");
  });

  test("groups one sender's close messages and breaks on another sender or a gap", () => {
    const messages = [
      message(1),
      message(2),
      message(3, { sender: "agent", senderTaskId: "tsk000000001" }),
      message(4, { sender: "agent", senderTaskId: "tsk000000002" }),
      message(5, { sender: "agent", senderTaskId: "tsk000000002" }),
      message(6, {
        sender: "agent",
        senderTaskId: "tsk000000002",
        createdAt: message(5).createdAt + GROUP_GAP_MS,
      }),
    ];
    const groups = groupMessages(messages, NOW).filter((b) => b.kind === "group");
    expect(groups.map((g) => (g.kind === "group" ? g.messages.map((m) => m.id) : []))).toEqual([
      [1, 2],
      [3],
      [4, 5],
      [6],
    ]);
  });

  test("system messages stand alone and break a group", () => {
    const blocks = groupMessages([message(1), message(2, { sender: "system" }), message(3)], NOW);
    expect(blocks.map((b) => b.kind)).toEqual(["day", "group", "system", "group"]);
  });

  test("a new day starts with a day line", () => {
    const yesterday = NOW - 24 * 60 * MINUTE;
    const blocks = groupMessages(
      [
        message(1, { createdAt: yesterday }),
        message(2, { createdAt: yesterday + MINUTE }),
        message(3),
      ],
      NOW,
    );
    expect(blocks.map((b) => (b.kind === "day" ? b.label : b.kind))).toEqual([
      "Yesterday",
      "group",
      "Today",
      "group",
    ]);
  });
});

describe("pausedItself", () => {
  test("reads the pause's kind from the core, never its sentence", () => {
    const limit = "Agents woke each other 6 times in a row without you.";
    expect(
      pausedItself(room({ paused: true, pauseKind: "wake-limit", pauseReason: "New words" })),
    ).toBe(true);
    // The core's own wording, but the user paused it: not "paused itself".
    expect(pausedItself(room({ paused: true, pauseKind: "user", pauseReason: limit }))).toBe(false);
    expect(pausedItself(room({ paused: true, pauseKind: "other", pauseReason: "Waiting." }))).toBe(
      false,
    );
    expect(pausedItself(room())).toBe(false);
  });
});

describe("isPauseNotice", () => {
  test("is the core's pause line for the room's reason", () => {
    const reason = "Agents woke each other 6 times in a row without you.";
    const paused = room({ paused: true, pauseReason: reason });
    const line = message(9, {
      sender: "system",
      text: `Room paused: ${reason} Resume the room to let the agents continue.`,
    });
    expect(isPauseNotice(paused, line)).toBe(true);
    expect(isPauseNotice(paused, message(1))).toBe(false);
    expect(isPauseNotice(room(), line)).toBe(false);
  });
});

describe("namedMembers", () => {
  test("lists named members with whether they have read the message", () => {
    const r = room();
    const [ada, bea] = r.members;
    if (!ada || !bea) throw new Error("room has no members");
    ada.lastReadMessageId = 7;
    const named = namedMembers(
      message(7, { mentions: ["tsk000000001", "tsk000000002", "tsk00000gone"] }),
      r,
    );
    expect(named).toEqual([
      { taskId: "tsk000000001", handle: "ada", hasRead: true },
      { taskId: "tsk000000002", handle: "bea-2", hasRead: false },
    ]);
  });
});

describe("room message paging", () => {
  test("upsert keeps id order and replaces by id", () => {
    const merged = upsertMessages(
      [message(1), message(3)],
      [message(2), message(3, { text: "x" })],
    );
    expect(merged.map((m) => [m.id, m.text])).toEqual([
      [1, "message 1"],
      [2, "message 2"],
      [3, "x"],
    ]);
  });

  test("a newest page joins what is loaded, or replaces it when there may be a gap", () => {
    const loaded = { messages: [message(1), message(2)], hasMore: true };
    expect(mergeNewestPage(loaded, { messages: [message(2), message(3)], hasMore: true })).toEqual({
      messages: [message(1), message(2), message(3)],
      hasMore: true,
    });
    const gap = { messages: [message(10), message(11)], hasMore: true };
    expect(mergeNewestPage(loaded, gap)).toEqual(gap);
    expect(mergeNewestPage(undefined, gap)).toEqual(gap);
  });

  test("an older page is prepended and decides hasMore", () => {
    const loaded = { messages: [message(5)], hasMore: true };
    expect(mergeOlderPage(loaded, { messages: [message(3), message(4)], hasMore: false })).toEqual({
      messages: [message(3), message(4), message(5)],
      hasMore: false,
    });
  });
});

describe("liveSummary", () => {
  const state = sampleState(NOW);
  const crew = state.tasks.slice(0, 2);
  const withMembers = (tasks: typeof crew) =>
    room({
      members: tasks.map((task, n) => ({
        roomId: "rom000000001",
        taskId: task.id,
        handle: `member${n}`,
        joinedAt: NOW,
        lastReadMessageId: 0,
      })),
    });

  test("says when there is nobody to wake", () => {
    expect(liveSummary(buildDirectory(withMembers([]), state.tasks, state.agents))).toBe(
      "No members",
    );
    const done = crew.map((task) => ({ ...task, status: "done" as const }));
    expect(liveSummary(buildDirectory(withMembers(done), done, state.agents))).toBe(
      "Everyone is done",
    );
  });

  test("otherwise is live, with who works or needs you", () => {
    const working = crew.map((task) => ({ ...task, status: "working" as const }));
    expect(liveSummary(buildDirectory(withMembers(working), working, state.agents))).toBe(
      "Live · 2 working",
    );
  });
});
