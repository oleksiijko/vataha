import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import type { BusEventFrame, Item, ItemOfKind, Session, Turn } from "@shared/contracts";
import { newId, randomHex } from "@shared/ids";
import { composeLaunchPrompt } from "@shared/launch-prompt";
import { z } from "zod";
import { seeder } from "../advisor/test-kit";
import { type Bus, createBus } from "../bus";
import { type Db, openDatabase } from "../db/db";
import { getSession, getTurn, insertRow, listItems, listTurns, turnToRow } from "../db/rows";
import { AcpSession } from "../engines/acp-session";
import { createEngineRegistry, FAKE_AGENT_PATH, fakeEngine } from "../engines/registry";
import type { EngineRegistry } from "../engines/types";
import { startServer } from "../http/server";
import { createWsHub } from "../http/ws";
import { isProcessRunning } from "../platform/process";
import { makeTempDir } from "../testing";
import {
  createSessionManager,
  markInterruptedTurns,
  PERMISSION_RESTART_NOTE,
  type SessionManagerDeps,
  type SessionManagerService,
  sessionRoutes,
} from "./session-manager";
import type { CreateSessionInput, PermissionPolicy } from "./types";

const cleanups: (() => void | Promise<void>)[] = [];
const dirs: string[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  // Folders go last: Windows refuses to remove a folder an engine still runs in.
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempDir(): string {
  const dir = makeTempDir();
  dirs.push(dir);
  return dir;
}

async function until<T>(read: () => T | null | undefined | false, ms = 10_000): Promise<T> {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = read();
    if (value) return value;
    if (Date.now() > deadline) throw new Error("Timed out waiting");
    await Bun.sleep(10);
  }
}

interface Harness {
  db: Db;
  bus: Bus;
  events: BusEventFrame[];
  engines: EngineRegistry;
  sessions: SessionManagerService;
  create(input?: Partial<CreateSessionInput>): Session;
  /** A new manager over the same database, as after a core restart. */
  restart(): Promise<SessionManagerService>;
  items(sessionId: string): Item[];
  ended(turnId: string): Promise<Turn>;
}

function setup(overrides: Partial<SessionManagerDeps> = {}): Harness {
  const dataDir = tempDir();
  const db = openDatabase(dataDir);
  cleanups.push(() => db.close());
  const bus = createBus();
  const events: BusEventFrame[] = [];
  bus.onAny((frame) => events.push(frame));
  const engines = createEngineRegistry({ db, bus, builtins: [fakeEngine()] });
  cleanups.push(() => engines.dispose());
  const make = () => {
    const manager = createSessionManager({ db, bus, engines, dataDir, ...overrides });
    cleanups.push(() => manager.stopAll());
    return manager;
  };
  const harness: Harness = {
    db,
    bus,
    events,
    engines,
    sessions: make(),
    create: (input = {}) =>
      harness.sessions.create({
        kind: "task",
        taskId: null,
        engineId: "fake",
        cwd: tempDir(),
        model: null,
        engineMode: null,
        autonomy: "ask",
        role: "crew",
        preamble: null,
        ...input,
      }),
    async restart() {
      await harness.sessions.stopAll();
      harness.sessions = make();
      return harness.sessions;
    },
    items: (sessionId) => harness.sessions.pageItems(sessionId, { limit: 500 }).items,
    ended: (turnId) =>
      until(() => {
        const turn = getTurn(db, turnId);
        return turn && turn.status !== "running" ? turn : null;
      }),
  };
  return harness;
}

const ofKind = <K extends Item["kind"]>(items: Item[], kind: K) =>
  items.filter((i): i is ItemOfKind<K> => i.kind === kind);
const texts = (items: Item[]) =>
  items.flatMap((i) => (i.kind === "agent_message" || i.kind === "user_message" ? [i.text] : []));

async function promptTurn(h: Harness, sessionId: string, text: string): Promise<Turn> {
  const started = await h.sessions.prompt(sessionId, { text, origin: "user" });
  if (!("turnId" in started)) throw new Error("expected the prompt to start a turn");
  return h.ended(started.turnId);
}

describe("SessionManager", () => {
  test("boot recovery does not question a dispatch already running in this core", async () => {
    const h = setup();
    const session = h.create();
    await h.sessions.prompt(session.id, { text: "delay: 10000", origin: "user" });
    await until(() => h.db.query("SELECT id FROM session_prompts WHERE state='sending'").get());
    expect(h.sessions.recoverDispatches()).toEqual([]);
    expect(ofKind(h.items(session.id), "question")).toEqual([]);
    await h.sessions.cancel(session.id);
  });

  test("shutdown retains an unacknowledged sending prompt for Resend or Discard", async () => {
    const entered = Promise.withResolvers<void>();
    const gate = Promise.withResolvers<void>();
    const sending = spyOn(AcpSession.prototype, "prompt").mockImplementation(async () => {
      entered.resolve();
      await gate.promise;
      throw new Error("Engine closed before receipt");
    });
    const h = setup();
    const session = h.create({ preamble: "REQUIRED_PREAMBLE" });
    const inputs = ["echo-prompt\nFIRST", "echo-prompt\nSECOND"];
    try {
      for (const text of inputs)
        await h.sessions.prompt(session.id, { text, origin: "user", shown: null });
      await entered.promise;
      const stopped = h.sessions.stopAll();
      gate.resolve();
      await stopped;
      expect(ofKind(h.items(session.id), "agent_message")).toEqual([]);
      const restarted = await h.restart();
      expect(restarted.queuedTexts(session.id)).toEqual(inputs);
      expect(restarted.recoverDispatches()).toEqual([]);
      const questions = ofKind(h.items(session.id), "question");
      expect(questions).toHaveLength(1);
      expect(questions[0]?.options).toEqual(["Resend message", "Discard message"]);
      expect(questions[0]?.text).toContain(inputs[0] ?? "");
    } finally {
      gate.resolve();
      sending.mockRestore();
    }
  });

  test("held launch expands references once and replays the persisted skills and text", async () => {
    const gate = Promise.withResolvers<void>();
    const h = setup({
      beforeTurn: async () => {
        await gate.promise;
        return "Assembly context";
      },
    });
    const seed = seeder(h.db);
    const cwd = tempDir();
    const task = seed.task(seed.project({ path: cwd }), null);
    const session = h.create({ taskId: task.id, cwd, preamble: "Workspace rules" });
    const input = composeLaunchPrompt(
      { instructions: "Keep changes small.", skills: ["review"] },
      "Read @late.ts and @missing.ts",
    );
    const received: string[][] = [];
    const sending = spyOn(AcpSession.prototype, "prompt").mockImplementation(async (blocks) => {
      received.push([...blocks]);
      const row = h.db
        .query<{ texts: string }, []>("SELECT texts FROM session_prompts WHERE state='sending'")
        .get();
      expect(JSON.parse(row?.texts ?? "null")).toEqual(blocks);
      if (received.length === 1) throw new Error("Receipt was lost");
      return { stopReason: "end_turn", usage: null };
    });
    try {
      await h.sessions.prompt(session.id, { text: input, origin: "user" });
      expect(received).toEqual([]);
      writeFileSync(join(cwd, "late.ts"), "available at dispatch");
      gate.resolve();
      await until(() =>
        ofKind(h.items(session.id), "question").some((item) => item.status === "pending"),
      );
      const expected = [
        "Workspace rules",
        `Assembly context\n\n${input.replace("@late.ts", join(cwd, "late.ts"))}`,
      ];
      expect(received).toEqual([expected]);
      expect(expected.join("\n").match(/Skills to use for this task/g)).toHaveLength(1);
      expect(ofKind(h.items(session.id), "user_message")[0]?.text).toBe(input);
      rmSync(join(cwd, "late.ts"));
      writeFileSync(join(cwd, "missing.ts"), "must stay unresolved on replay");
      const restarted = await h.restart();
      expect(restarted.recoverDispatches()).toEqual([]);
      const review = ofKind(h.items(session.id), "question").find(
        (item) => item.status === "pending",
      );
      if (!review) throw new Error("Missing delivery review");
      expect(review.purpose).toBe("delivery_review");
      restarted.answerQuestion(review.requestId, "Resend message");
      await until(() => received.length === 2 && !restarted.isBusy(session.id));
      expect(received).toEqual([expected, expected]);
      expect(h.db.query("SELECT id FROM session_prompts").all()).toEqual([]);
    } finally {
      gate.resolve();
      sending.mockRestore();
    }
  });

  test("the first gated prompt stays before its accepted-handover notice", async () => {
    const gate = Promise.withResolvers<void>();
    const h = setup({
      beforeTurn: async () => {
        await gate.promise;
        return null;
      },
    });
    const session = h.create();
    try {
      await h.sessions.prompt(session.id, { text: "reply: accepted", origin: "user" });
      h.sessions.addNotice(session.id, { level: "info", text: "Accepted handover" });
      gate.resolve();
      await until(() => !h.sessions.isBusy(session.id));
      expect(h.items(session.id).map((item) => item.kind)).toEqual([
        "user_message",
        "notice",
        "agent_message",
      ]);
    } finally {
      gate.resolve();
    }
  });

  test("shutdown retains a prepared prompt that never reached the engine", async () => {
    const entered = Promise.withResolvers<void>();
    const gate = Promise.withResolvers<void>();
    const h = setup({
      preambleContext: async () => {
        entered.resolve();
        await gate.promise;
        return null;
      },
    });
    const session = h.create({ preamble: "Instructions" });
    await h.sessions.prompt(session.id, {
      text: "reply: retained input",
      shown: null,
      origin: "landing",
    });
    await entered.promise;
    const stopped = h.sessions.stopAll();
    gate.resolve();
    await stopped;
    expect(h.sessions.queuedTexts(session.id)).toEqual(["reply: retained input"]);
    expect(ofKind(h.items(session.id), "agent_message")).toEqual([]);
    const restarted = await h.restart();
    expect(restarted.recoverDispatches()).toEqual([]);
    expect(restarted.release(session.id)).toBe(true);
    await until(() => !restarted.isBusy(session.id));
    expect(ofKind(h.items(session.id), "agent_message").map((item) => item.text)).toEqual([
      "retained input",
    ]);
    expect(h.db.query("SELECT id FROM session_prompts").all()).toEqual([]);
  });

  for (const shown of ["Only the user's message", null]) {
    test(`a gated ${shown === null ? "hidden" : "displayed"} prompt keeps its input and display across restart`, async () => {
      const gate = Promise.withResolvers<void>();
      const h = setup({
        beforeTurn: async () => {
          await gate.promise;
          return null;
        },
      });
      const session = h.create();
      const input = "Task and handoff context\necho-prompt";
      await h.sessions.prompt(session.id, { text: input, origin: "user", shown });
      const visible = shown === null ? [] : [shown];
      expect(ofKind(h.items(session.id), "user_message").map((item) => item.text)).toEqual(visible);
      await h.restart();
      expect(h.sessions.queuedTexts(session.id)).toEqual([input]);
      gate.resolve();
      expect(h.sessions.release(session.id)).toBe(true);
      await until(() => listTurns(h.db, session.id).some((turn) => turn.status === "completed"));
      expect(ofKind(h.items(session.id), "user_message").map((item) => item.text)).toEqual(visible);
      expect(ofKind(h.items(session.id), "agent_message").map((item) => item.text)).toEqual([
        input,
      ]);
      expect(h.sessions.queuedTexts(session.id)).toEqual([]);
    });
  }

  test("a landing holds prompts in the visible queue and dispatches them in order afterwards", async () => {
    const gate = Promise.withResolvers<void>();
    const h = setup({
      beforeTurn: async () => {
        await gate.promise;
        return "Integrated work is ready.";
      },
    });
    const session = h.create();
    expect(await h.sessions.prompt(session.id, { text: "first", origin: "user" })).toEqual({
      queued: true,
    });
    expect(await h.sessions.prompt(session.id, { text: "second", origin: "wake" })).toEqual({
      queued: true,
    });
    expect(listTurns(h.db, session.id)).toEqual([]);
    expect(ofKind(h.items(session.id), "user_message").every((i) => i.queued)).toBe(true);
    gate.resolve();
    await until(
      () => listTurns(h.db, session.id).filter((t) => t.status === "completed").length === 2,
    );
    expect(listTurns(h.db, session.id).map((t) => t.origin)).toEqual(["user", "wake"]);
    expect(ofKind(h.items(session.id), "user_message").every((i) => !i.queued)).toBe(true);
  });

  test("Stop while a landing holds a prompt keeps that prompt held", async () => {
    const gate = Promise.withResolvers<void>();
    const h = setup({
      beforeTurn: async () => {
        await gate.promise;
        return null;
      },
    });
    const session = h.create();
    await h.sessions.prompt(session.id, { text: "first", origin: "user" });
    await h.sessions.stop(session.id);
    gate.resolve();
    await Bun.sleep(20);
    expect(listTurns(h.db, session.id)).toEqual([]);
    expect(ofKind(h.items(session.id), "user_message")[0]?.queued).toBe(true);
    await h.sessions.prompt(session.id, { text: "resume", origin: "user" });
    await until(
      () => listTurns(h.db, session.id).filter((t) => t.status === "completed").length === 2,
    );
  });
  test("account launches keep private homes despite Agent overrides and never inherit API credentials", async () => {
    const h = setup({
      launchExtras: () => ({
        args: [],
        env: { HOME: "wrong-home", home: "wrong-case-home", OPENAI_API_KEY: "fixture-key" },
      }),
    });
    const one = h.engines.addAccount({ engineId: "fake", name: "Work", command: null });
    const two = h.engines.addAccount({ engineId: "fake", name: "Personal", command: null });
    for (const account of [one, two]) {
      const session = h.create({ engineId: account.id });
      const turn = await promptTurn(
        h,
        session.id,
        "echo-env: HOME\necho-env: home\necho-env: OPENAI_API_KEY",
      );
      expect(turn.status).toBe("completed");
      expect(texts(h.items(session.id))).toContain(`env:HOME=${account.account?.directory}`);
      expect(texts(h.items(session.id))).toContain("env:OPENAI_API_KEY unset");
      if (process.platform !== "win32")
        expect(texts(h.items(session.id))).toContain("env:home unset");
    }
  });

  test("streams every item kind and persists it in order", async () => {
    const h = setup();
    const session = h.create({ autonomy: "free" });
    const turn = await promptTurn(
      h,
      session.id,
      [
        "reply: hello world",
        "think: hmm",
        "tool: Read a",
        "plan: [~] a; b",
        "plan: [x] a; [x] b",
        "notice: careful",
        "permission: Edit b",
        "usage: 3 4",
      ].join("\n"),
    );
    expect(turn).toMatchObject({
      status: "completed",
      stopReason: "end_turn",
      usage: { inputTokens: 3, outputTokens: 4, totalTokens: 7 },
    });

    const items = h.items(session.id);
    expect(items.map((i) => i.kind)).toEqual([
      "user_message",
      "agent_message",
      "agent_thought",
      "tool_call",
      "plan",
      "notice",
      "tool_call",
      "agent_message",
    ]);
    expect(items.every((i) => i.turnId === turn.id)).toBe(true);
    expect(texts(items)).toEqual([
      expect.stringContaining("reply: hello world"),
      "hello world",
      "permission: allow-once",
    ]);
    expect(ofKind(items, "agent_thought")[0]?.text).toBe("hmm");
    const [read, edit] = ofKind(items, "tool_call");
    expect(read).toMatchObject({
      title: "Read a",
      toolKind: "read",
      status: "completed",
      content: [{ type: "content", content: { type: "text", text: "done: Read a" } }],
    });
    // Free autonomy allows without showing a permission request.
    expect(edit).toMatchObject({ title: "Edit b", status: "completed" });
    expect(ofKind(items, "permission")).toHaveLength(0);
    expect(ofKind(items, "plan")[0]?.entries).toEqual([
      { content: "a", status: "completed" },
      { content: "b", status: "completed" },
    ]);
    expect(ofKind(items, "notice")[0]).toMatchObject({ level: "warning", text: "careful" });

    // The bus saw the same items in the same order, and the deltas add up to the stored text.
    const firstUpserts = [
      ...new Map(
        h.events.flatMap((e) => (e.t === "item.upsert" ? [[e.item.id, e.item] as const] : [])),
      ).values(),
    ];
    expect(firstUpserts.map((i) => i.id)).toEqual(items.map((i) => i.id));
    const reply = items[1];
    const firstUpsert = h.events.find((e) => e.t === "item.upsert" && e.item.id === reply?.id);
    const deltas = h.events.flatMap((e) =>
      e.t === "item.delta" && e.itemId === reply?.id ? [e.delta] : [],
    );
    expect(deltas.length).toBeGreaterThan(0);
    const streamed =
      firstUpsert?.t === "item.upsert" && firstUpsert.item.kind === "agent_message"
        ? firstUpsert.item.text + deltas.join("")
        : null;
    expect(streamed).toBe("hello world");
    expect(
      h.events
        .filter((e) => e.t === "turn.updated")
        .map((e) => (e.t === "turn.updated" ? e.turn.status : null)),
    ).toEqual(["running", "completed"]);
  }, 20_000);

  test("fills in a message that is still streaming when items are paged", async () => {
    const h = setup();
    const session = h.create();
    const started = await h.sessions.prompt(session.id, {
      text: "reply: abcdefghi\ndelay: 2000",
      origin: "user",
    });
    const replyId = await until(() =>
      h.events.find((e) => e.t === "item.upsert" && e.item.kind === "agent_message")?.t ===
      "item.upsert"
        ? h.events.flatMap((e) =>
            e.t === "item.upsert" && e.item.kind === "agent_message" ? [e.item.id] : [],
          )[0]
        : null,
    );
    await until(() => h.events.filter((e) => e.t === "item.delta").length >= 2);
    const paged = h.sessions
      .pageItems(session.id, { limit: 10 })
      .items.find((i) => i.id === replyId);
    expect(paged?.kind === "agent_message" ? paged.text : null).toBe("abcdefghi");
    // Only whole messages are written; the row still holds the first chunk.
    const stored = listItems(h.db, session.id, { limit: 10 }).items.find((i) => i.id === replyId);
    expect(stored?.kind === "agent_message" ? stored.text : null).toBe("abc");
    await h.sessions.cancel(session.id);
    if ("turnId" in started) expect((await h.ended(started.turnId)).status).toBe("cancelled");
  }, 20_000);

  test("queues prompts while a turn runs and merges waiting wake digests", async () => {
    const h = setup();
    const session = h.create();
    const roomId = newId();
    const seen = { busyWhenFirstEnded: null as boolean | null };
    const first = await h.sessions.prompt(session.id, {
      text: "delay: 500\nreply: one",
      origin: "user",
    });
    if (!("turnId" in first)) throw new Error("expected a turn");
    h.bus.on("turn.updated", ({ turn }) => {
      if (turn.id === first.turnId && turn.status !== "running")
        seen.busyWhenFirstEnded = h.sessions.isBusy(session.id);
    });

    expect(await h.sessions.prompt(session.id, { text: "reply: two", origin: "user" })).toEqual({
      queued: true,
    });
    await h.sessions.prompt(session.id, {
      text: "echo-prompt\nroom says a",
      origin: "wake",
      wakeDepth: 1,
      digest: { roomId, messageIds: [1, 2] },
    });
    await h.sessions.prompt(session.id, {
      text: "room says b",
      origin: "wake",
      wakeDepth: 3,
      digest: { roomId, messageIds: [2, 3] },
    });
    expect(h.sessions.isBusy(session.id)).toBe(true);
    const queued = h.items(session.id);
    expect(ofKind(queued, "user_message").map((i) => i.queued)).toEqual([false, true]);
    expect(ofKind(queued, "room_digest").map((i) => i.messageIds)).toEqual([[1, 2, 3]]);

    await until(
      () => listTurns(h.db, session.id).filter((t) => t.status === "completed").length === 3,
    );
    expect(seen.busyWhenFirstEnded).toBe(true);
    expect(h.sessions.isBusy(session.id)).toBe(false);
    const turns = listTurns(h.db, session.id);
    expect(turns.map((t) => [t.origin, t.wakeDepth])).toEqual([
      ["user", 0],
      ["user", 0],
      ["wake", 3],
    ]);
    const items = h.items(session.id);
    expect(items.map((i) => i.kind)).toEqual([
      "user_message",
      "agent_message",
      "user_message",
      "agent_message",
      "room_digest",
      "agent_message",
    ]);
    expect(ofKind(items, "user_message").map((i) => i.queued)).toEqual([false, false]);
    expect(items[2]?.turnId).toBe(turns[1]?.id ?? "");
    expect(items[4]?.turnId).toBe(turns[2]?.id ?? "");
    expect(texts(items).at(-1)).toBe("echo-prompt\nroom says a\n\nroom says b");
  }, 20_000);

  test("cancels the running turn and carries on with the queue", async () => {
    const h = setup();
    const session = h.create();
    const first = await h.sessions.prompt(session.id, {
      text: "reply: started\ndelay: 30000",
      origin: "user",
    });
    await h.sessions.prompt(session.id, { text: "reply: after", origin: "user" });
    await until(() => texts(h.items(session.id)).includes("started"));
    await h.sessions.cancel(session.id);
    if (!("turnId" in first)) throw new Error("expected a turn");
    expect(getTurn(h.db, first.turnId)).toMatchObject({
      status: "cancelled",
      stopReason: "cancelled",
    });
    await until(() => texts(h.items(session.id)).includes("after"));

    // Cancelling while the engine is still starting needs no engine at all.
    const fresh = h.create();
    const turn = await h.sessions.prompt(fresh.id, { text: "reply: never", origin: "user" });
    const started = Date.now();
    await h.sessions.cancel(fresh.id);
    expect(Date.now() - started).toBeLessThan(3_000);
    if ("turnId" in turn) expect((await h.ended(turn.turnId)).status).toBe("cancelled");
    expect(texts(h.items(fresh.id))).not.toContain("never");
  }, 20_000);

  test("asks for permission and answers the engine", async () => {
    const h = setup();
    const session = h.create();
    const pendingPermission = () =>
      ofKind(h.items(session.id), "permission").find((p) => p.status === "pending");

    let turn = await h.sessions.prompt(session.id, { text: "permission: Edit x", origin: "user" });
    const asked = await until(pendingPermission);
    expect(asked.options.map((o) => o.kind)).toEqual(["allow_once", "allow_always", "reject_once"]);
    expect(() => h.sessions.answerPermission(asked.requestId, "nope")).toThrow("not one of");
    h.sessions.answerPermission(asked.requestId, "allow-always");
    if ("turnId" in turn) expect((await h.ended(turn.turnId)).status).toBe("completed");
    expect(texts(h.items(session.id)).at(-1)).toBe("permission: allow-always");
    expect(ofKind(h.items(session.id), "permission")[0]).toMatchObject({
      status: "answered",
      selectedOptionId: "allow-always",
    });
    expect(() => h.sessions.answerPermission(asked.requestId, "allow-once")).toThrow(
      "already answered",
    );
    expect(() => h.sessions.answerPermission("unknown00000", null)).toThrow("Unknown permission");

    turn = await h.sessions.prompt(session.id, { text: "permission: Delete y", origin: "user" });
    h.sessions.answerPermission((await until(pendingPermission)).requestId, null);
    if ("turnId" in turn) await h.ended(turn.turnId);
    expect(texts(h.items(session.id)).at(-1)).toBe("permission: reject");
    expect(ofKind(h.items(session.id), "tool_call").at(-1)?.status).toBe("failed");

    turn = await h.sessions.prompt(session.id, { text: "permission: Move z", origin: "user" });
    const cancelled = await until(pendingPermission);
    await h.sessions.cancel(session.id);
    if ("turnId" in turn) expect((await h.ended(turn.turnId)).status).toBe("cancelled");
    expect(
      ofKind(h.items(session.id), "permission").find((p) => p.id === cancelled.id)?.status,
    ).toBe("cancelled");
  }, 20_000);

  test("round-trips a question, keeps it past the engine's patience, and stop withdraws it", async () => {
    const h = setup();
    const session = h.create();
    const answer = h.sessions.askUser(session.id, { text: "Which one?", options: ["a", "b"] });
    const asked = await until(() => ofKind(h.items(session.id), "question")[0]);
    expect(asked).toMatchObject({
      text: "Which one?",
      options: ["a", "b"],
      status: "pending",
      turnId: null,
    });
    expect(h.sessions.isBusy(session.id)).toBe(true);
    h.sessions.answerQuestion(asked.requestId, "b");
    expect(await answer).toBe("b");
    expect(h.sessions.isBusy(session.id)).toBe(false);
    expect(() => h.sessions.answerQuestion(asked.requestId, "a")).toThrow("already answered");
    expect(() => h.sessions.answerQuestion("unknown00000", "a")).toThrow("Unknown question");

    // The engine gives up on the call: the question stays, its answer becomes a message.
    const giveUp = new AbortController();
    const dropped = h.sessions.askUser(session.id, { text: "Still?", options: [] }, giveUp.signal);
    const droppedItem = await until(() => ofKind(h.items(session.id), "question")[1]);
    expect(droppedItem.agentWaiting).toBe(true);
    giveUp.abort();
    await expect(dropped).rejects.toThrow("stopped waiting");
    expect(ofKind(h.items(session.id), "question")[1]).toMatchObject({
      status: "pending",
      agentWaiting: false,
    });
    expect(h.sessions.isBusy(session.id)).toBe(true);
    // Answered while a turn runs, the message waits in the queue behind it.
    const running = await h.sessions.prompt(session.id, {
      text: "delay: 300\nreply: busy",
      origin: "user",
    });
    if (!("turnId" in running)) throw new Error("expected a turn");
    h.sessions.answerQuestion(droppedItem.requestId, "a");
    expect(ofKind(h.items(session.id), "question")[1]).toMatchObject({
      status: "answered",
      answer: "a",
    });
    expect(ofKind(h.items(session.id), "user_message").at(-1)).toMatchObject({
      text: 'Answer to your question "Still?": a',
      queued: true,
    });
    await h.ended(running.turnId);
    const turns = await until(() => {
      const all = listTurns(h.db, session.id);
      return all.length === 2 && all[1]?.status === "completed" ? all : null;
    });
    expect(turns.map((t) => t.origin)).toEqual(["user", "user"]);
    expect(texts(h.items(session.id)).slice(-2)).toEqual([
      'Answer to your question "Still?": a',
      "ok",
    ]);
    expect(() => h.sessions.answerQuestion(droppedItem.requestId, "b")).toThrow("already answered");

    // Answered while nothing runs, it starts a turn. A turn that ends lets go of a question too.
    await h.sessions.prompt(session.id, { text: "delay: 300\nreply: asked", origin: "user" });
    const idle = h.sessions.askUser(session.id, { text: "Later?", options: [] });
    const idleItem = await until(() => ofKind(h.items(session.id), "question")[2]);
    await expect(idle).rejects.toThrow("stopped waiting");
    await until(() => listTurns(h.db, session.id)[2]?.status === "completed");
    expect(ofKind(h.items(session.id), "question")[2]).toMatchObject({
      status: "pending",
      agentWaiting: false,
    });
    h.sessions.answerQuestion(idleItem.requestId, "now");
    const answered = await until(() => listTurns(h.db, session.id)[3]);
    expect((await h.ended(answered.id)).status).toBe("completed");

    // Stop withdraws a question, also one the engine still waits for.
    const second = h.sessions.askUser(session.id, { text: "Again?", options: [] });
    await until(() => ofKind(h.items(session.id), "question")[3]);
    // Bun's `expect(…).rejects` waits for the promise, so the outcome is caught first.
    const outcome = second.then(
      () => "answered",
      (error: unknown) => String(error),
    );
    await h.sessions.stop(session.id);
    expect(await outcome).toContain("withdrawn");
    expect(ofKind(h.items(session.id), "question")[3]?.status).toBe("cancelled");
    expect(h.sessions.isBusy(session.id)).toBe(false);
    expect(h.sessions.askUser("unknown00000", { text: "x", options: [] })).rejects.toThrow(
      "Unknown session",
    );
  }, 20_000);

  test("a question outlives the core: its answer goes to the session as a message", async () => {
    const h = setup();
    const session = h.create();
    const asked = h.sessions.askUser(session.id, { text: "Colour?", options: [] });
    const question = await until(() => ofKind(h.items(session.id), "question")[0]);
    // Shutting down lets go of the call but keeps the question.
    const letGo = asked.then(
      () => "answered",
      (error: unknown) => String(error),
    );
    await h.restart();
    expect(await letGo).toContain("stopped waiting");
    expect(ofKind(h.items(session.id), "question")[0]).toMatchObject({ status: "pending" });

    // A crash leaves the call marked waiting; the next start lets go of it.
    const row = h.db.query<{ data: string }, [string]>("SELECT data FROM items WHERE id = ?1");
    const data = { ...JSON.parse(row.get(question.id)?.data ?? "{}"), agentWaiting: true };
    h.db.query("UPDATE items SET data = ?1 WHERE id = ?2").run(JSON.stringify(data), question.id);
    await h.restart();
    expect(ofKind(h.items(session.id), "question")[0]).toMatchObject({
      status: "pending",
      agentWaiting: false,
    });
    expect(h.sessions.isBusy(session.id)).toBe(true);

    h.sessions.answerQuestion(question.requestId, "red\necho-prompt");
    const turn = await until(() => listTurns(h.db, session.id)[0]);
    expect((await h.ended(turn.id)).status).toBe("completed");
    expect(texts(h.items(session.id)).at(-1)).toContain('Answer to your question "Colour?": red');
    expect(ofKind(h.items(session.id), "question")[0]).toMatchObject({
      status: "answered",
      answer: "red\necho-prompt",
    });
    expect(h.sessions.isBusy(session.id)).toBe(false);

    // Stop withdraws a question kept from before a restart, though no engine runs for it.
    const again = h.sessions.askUser(session.id, { text: "Again?", options: [] });
    again.catch(() => {});
    await until(() => ofKind(h.items(session.id), "question")[1]);
    await h.restart();
    expect(h.sessions.isBusy(session.id)).toBe(true);
    await h.sessions.stop(session.id);
    expect(ofKind(h.items(session.id), "question")[1]?.status).toBe("cancelled");
    expect(h.sessions.isBusy(session.id)).toBe(false);
  }, 20_000);

  test("an answer never prompts a chat that only holds notices", async () => {
    const h = setup();
    // A flow card's chat: engine id "", so nothing may start a turn in it.
    const session = h.create({ engineId: "" });
    const asked = h.sessions.askUser(session.id, { text: "Colour?", options: [] });
    const letGo = asked.then(
      () => "answered",
      (error: unknown) => String(error),
    );
    const question = await until(() => ofKind(h.items(session.id), "question")[0]);
    await h.restart();
    expect(await letGo).toContain("stopped waiting");

    expect(() => h.sessions.answerQuestion(question.requestId, "red")).toThrow(
      "only holds notices",
    );
    expect(listTurns(h.db, session.id)).toEqual([]);
    expect(texts(h.items(session.id))).toEqual([]);
    expect(ofKind(h.items(session.id), "question")[0]).toMatchObject({ status: "pending" });
    // Stop still withdraws it.
    await h.sessions.stop(session.id);
    expect(ofKind(h.items(session.id), "question")[0]?.status).toBe("cancelled");
  });

  test("a permission left pending by a crash is cancelled at start-up, with one notice", async () => {
    const h = setup();
    const session = h.create();
    await h.sessions.prompt(session.id, { text: "permission: Edit x", origin: "user" });
    const asked = await until(() => ofKind(h.items(session.id), "permission")[0]);
    await h.restart();

    // A crash leaves the request pending; a clean stop does not, so put it back.
    const row = h.db.query<{ data: string }, [string]>("SELECT data FROM items WHERE id = ?1");
    const data = { ...JSON.parse(row.get(asked.id)?.data ?? "{}"), status: "pending" };
    h.db.query("UPDATE items SET data = ?1 WHERE id = ?2").run(JSON.stringify(data), asked.id);
    await h.restart();
    expect(ofKind(h.items(session.id), "permission")[0]).toMatchObject({
      status: "cancelled",
      selectedOptionId: null,
    });
    const notices = () =>
      ofKind(h.items(session.id), "notice").filter((n) => n.text === PERMISSION_RESTART_NOTE);
    expect(notices()).toHaveLength(1);
    const delivery = ofKind(h.items(session.id), "question").find(
      (item) => item.status === "pending",
    );
    expect(delivery?.options).toEqual(["Resend message", "Discard message"]);
    if (!delivery) throw new Error("Missing delivery review");
    h.sessions.answerQuestion(delivery.requestId, "Discard message");
    expect(h.sessions.isBusy(session.id)).toBe(false);
    expect(() => h.sessions.answerPermission(asked.requestId, "allow-once")).toThrow();

    // A later start finds nothing pending and adds nothing.
    await h.restart();
    expect(notices()).toHaveLength(1);
  }, 20_000);

  test("reports failed turns", async () => {
    const h = setup();
    const session = h.create();
    expect((await promptTurn(h, session.id, "fail: boom")).status).toBe("failed");
    expect(ofKind(h.items(session.id), "notice").at(-1)).toMatchObject({
      level: "error",
      text: expect.stringContaining("boom"),
    });
    // Gemini CLI turning the account away reads as one plain sentence over ACP too.
    const refused = await promptTurn(
      h,
      session.id,
      "fail: IneligibleTierError: This client is no longer supported for Gemini Code Assist for individuals.",
    );
    expect(refused.status).toBe("failed");
    expect(ofKind(h.items(session.id), "notice").at(-1)?.text).toBe(
      "Google no longer serves this account type through Gemini CLI, so switch this agent to the Antigravity engine.",
    );

    expect((await promptTurn(h, session.id, "reply: before\ncrash")).status).toBe("failed");
    expect(ofKind(h.items(session.id), "notice").at(-1)?.text).toContain("exited with code 3");
    const uncertain = ofKind(h.items(session.id), "question").at(-1);
    if (!uncertain) throw new Error("The unacknowledged input needs a resend decision");
    expect(h.sessions.queuedTexts(session.id)).toEqual(["reply: before\ncrash"]);
    h.sessions.answerQuestion(uncertain.requestId, "Discard message");
    // The next prompt starts the engine again.
    expect((await promptTurn(h, session.id, "reply: back")).status).toBe("completed");

    const missing = h.create({ engineId: "gone" });
    expect((await promptTurn(h, missing.id, "hi")).status).toBe("failed");
    expect(ofKind(h.items(missing.id), "notice").at(-1)?.text).toContain('"gone" no longer exists');

    expect((await promptTurn(h, session.id, "stop: max_tokens")).stopReason).toBe("max_tokens");
    expect(ofKind(h.items(session.id), "notice").at(-1)?.text).toContain("token limit");
  }, 20_000);

  test("marks turns left running by an earlier core as interrupted", () => {
    const h = setup();
    const session = h.create();
    const turn: Turn = {
      id: newId(),
      sessionId: session.id,
      origin: "user",
      status: "running",
      stopReason: null,
      wakeDepth: 0,
      usage: null,
      startedAt: 1,
      endedAt: null,
    };
    insertRow(h.db, "turns", turnToRow(turn));
    const marked = markInterruptedTurns(h.db, h.bus, 5);
    expect(marked).toEqual([{ ...turn, status: "interrupted", endedAt: 5 }]);
    expect(getTurn(h.db, turn.id)?.status).toBe("interrupted");
    expect(h.events).toContainEqual({
      t: "turn.updated",
      turn: { ...turn, status: "interrupted", endedAt: 5 },
    });
  });

  test("stops an idle engine and continues its session later", async () => {
    const h = setup({ idleStopMs: 200 });
    const session = h.create();
    await promptTurn(h, session.id, "echo-pid");
    const pid = Number(texts(h.items(session.id)).at(-1));
    const engineSessionId = getSession(h.db, session.id)?.engineSessionId;
    expect(engineSessionId).toStartWith("fake-");
    await until(() => !isProcessRunning(pid));

    await promptTurn(h, session.id, "echo-pid");
    expect(Number(texts(h.items(session.id)).at(-1))).not.toBe(pid);
    // The engine session was loaded, not replaced, and its replayed history was not shown.
    expect(getSession(h.db, session.id)?.engineSessionId).toBe(engineSessionId ?? "");
    expect(texts(h.items(session.id))).not.toContain("(earlier reply)");
  }, 20_000);

  test("sends the preamble once and applies the model and mode", async () => {
    const h = setup();
    const session = h.create({
      preamble: "You are a test.",
      model: "fake-large",
      engineMode: "plan",
    });
    await promptTurn(h, session.id, "echo-prompt");
    expect(texts(h.items(session.id)).at(-1)).toBe("You are a test. | echo-prompt");
    await promptTurn(h, session.id, "echo-session");
    expect(JSON.parse(texts(h.items(session.id)).at(-1) ?? "{}")).toMatchObject({
      model: "fake-large",
      mode: "plan",
      cwd: session.cwd,
    });
    await promptTurn(h, session.id, "echo-prompt");
    expect(texts(h.items(session.id)).at(-1)).toBe("echo-prompt");
    expect(h.engines.get("fake")?.models.map((m) => m.id)).toEqual(["fake-small", "fake-large"]);
    expect(h.engines.get("fake")?.modes.map((m) => m.id)).toEqual(["default", "plan"]);

    const other = h.create({ model: "gpt-unknown" });
    await promptTurn(h, other.id, "reply: hi");
    expect(ofKind(h.items(other.id), "notice")[0]?.text).toContain(
      'does not offer the model "gpt-unknown"',
    );
  }, 20_000);

  test("continues the engine session after a restart, or says it started fresh", async () => {
    const h = setup();
    const session = h.create();
    await promptTurn(h, session.id, "reply: first");
    const engineSessionId = getSession(h.db, session.id)?.engineSessionId;
    await h.restart();
    expect((await promptTurn(h, session.id, "reply: again")).status).toBe("completed");
    expect(getSession(h.db, session.id)?.engineSessionId).toBe(engineSessionId ?? "");
    expect(ofKind(h.items(session.id), "notice")).toHaveLength(0);

    h.engines.addCustom({
      id: "fake-no-load",
      label: "Fake without load",
      command: process.execPath,
      args: [FAKE_AGENT_PATH],
      env: { VATAHA_FAKE_NO_LOAD: "1" },
    });
    const custom = h.create({ engineId: "fake-no-load", preamble: "Remember this." });
    await promptTurn(h, custom.id, "echo-prompt");
    await h.restart();
    await promptTurn(h, custom.id, "echo-prompt");
    expect(ofKind(h.items(custom.id), "notice")[0]?.text).toContain(
      "cannot continue an earlier session",
    );
    // A new engine session gets the preamble again.
    expect(texts(h.items(custom.id)).at(-1)).toBe("Remember this. | echo-prompt");
  }, 30_000);

  test("launch facts distinguish rejected requests from negotiated model and mode", async () => {
    const h = setup();
    const session = h.create({
      model: "does-not-exist",
      engineMode: "ultra",
      launch: {
        agentId: null,
        agentRevision: 0,
        skillsSupported: true,
        name: "Requested settings",
        color: "teal",
        engineId: "fake",
        engineLabel: "Fake",
        driver: "acp",
        model: "does-not-exist",
        engineMode: "ultra",
        autonomy: "ask",
        instructions: "",
        skills: [],
      },
    });
    await promptTurn(h, session.id, "echo-session");
    expect(getSession(h.db, session.id)?.launch).toMatchObject({
      model: "does-not-exist",
      engineMode: "ultra",
      effectiveModel: "fake-small",
      effectiveMode: "default",
    });
    await h.restart();
    expect(getSession(h.db, session.id)?.launch).toMatchObject({
      effectiveModel: "fake-small",
      effectiveMode: "default",
    });
  });

  test("a reopened session keeps private launch arguments and environment", async () => {
    let extras = {
      args: ["--approved-extra"],
      env: { CREW_PRIVATE_VALUE: "approved-private-value" },
    };
    const h = setup({ launchExtras: () => extras });
    const session = h.create();
    await promptTurn(h, session.id, "echo-args\necho-env: CREW_PRIVATE_VALUE");
    extras = {
      args: ["--unapproved-extra"],
      env: { CREW_PRIVATE_VALUE: "unapproved-private-value" },
    };
    await h.restart();
    await promptTurn(h, session.id, "echo-args\necho-env: CREW_PRIVATE_VALUE");
    const replies = ofKind(h.items(session.id), "agent_message").map((item) => item.text);
    expect(replies.filter((text) => text.includes("--approved-extra"))).toHaveLength(2);
    expect(
      replies.filter((text) => text === "env:CREW_PRIVATE_VALUE=approved-private-value"),
    ).toHaveLength(2);
    expect(JSON.stringify(getSession(h.db, session.id))).not.toContain("private-value");
    expect(JSON.stringify(getSession(h.db, session.id))).not.toContain("--approved-extra");
  });

  test("an engine that starts over retains frozen instructions and skills", async () => {
    const h = setup();
    h.engines.addCustom({
      id: "fake-no-load",
      label: "Fake without load",
      command: process.execPath,
      args: [FAKE_AGENT_PATH],
      env: { VATAHA_FAKE_NO_LOAD: "1" },
    });
    const session = h.create({
      engineId: "fake-no-load",
      preamble: "Workspace rules.",
      launch: {
        agentId: null,
        agentRevision: 0,
        skillsSupported: true,
        name: "Original agent",
        color: "teal",
        engineId: "fake-no-load",
        engineLabel: "Fake without load",
        driver: "acp",
        model: null,
        engineMode: null,
        autonomy: "ask",
        instructions: "Keep the original launch instructions.",
        skills: ["review"],
      },
    });
    await promptTurn(h, session.id, "reply: first");
    await h.restart();
    await promptTurn(h, session.id, "echo-prompt");
    const answer = texts(h.items(session.id)).at(-1);
    expect(answer).toContain("Keep the original launch instructions.");
    expect(answer).toContain("/review");
    expect(answer).toContain("Workspace rules.");
  }, 20_000);

  test("stop holds the queue until the next prompt, also across a restart", async () => {
    const h = setup();
    const session = h.create();
    const first = await h.sessions.prompt(session.id, {
      text: "reply: x\ndelay: 30000",
      origin: "user",
    });
    await h.sessions.prompt(session.id, { text: "reply: queued", origin: "user" });
    await until(() => texts(h.items(session.id)).includes("x"));
    await h.sessions.stop(session.id);
    if ("turnId" in first) expect(getTurn(h.db, first.turnId)?.status).toBe("cancelled");
    expect(h.sessions.isBusy(session.id)).toBe(false);
    expect(ofKind(h.items(session.id), "user_message").map((i) => i.queued)).toEqual([false, true]);

    const manager = await h.restart();
    expect(manager.isBusy(session.id)).toBe(false);
    expect(await manager.prompt(session.id, { text: "reply: new", origin: "user" })).toEqual({
      queued: true,
    });
    await until(() => texts(h.items(session.id)).includes("new"));
    expect(texts(h.items(session.id)).slice(-4)).toEqual([
      "reply: queued",
      "queued",
      "reply: new",
      "new",
    ]);
  }, 20_000);

  test("adds notices outside turns", () => {
    const h = setup();
    const session = h.create();
    const notice = h.sessions.addNotice(session.id, { level: "info", text: "setup ran" });
    expect(notice).toMatchObject({ kind: "notice", turnId: null, seq: 1, text: "setup ran" });
    expect(() => h.sessions.addNotice("unknown00000", { level: "info", text: "x" })).toThrow(
      "Unknown session",
    );
  });

  test("hands the session's MCP servers to the engine", async () => {
    const seen: { sessionIds: string[]; auth: (string | null)[] } = { sessionIds: [], auth: [] };
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(req) {
        seen.auth.push(req.headers.get("authorization"));
        const mcp = new McpServer({ name: "test", version: "1.0.0" });
        mcp.registerTool("echo", { inputSchema: { text: z.string() } }, ({ text }) => ({
          content: [{ type: "text", text: `echo ${text}` }],
        }));
        const transport = new WebStandardStreamableHTTPServerTransport({
          sessionIdGenerator: undefined,
          enableJsonResponse: true,
        });
        await mcp.connect(transport);
        return transport.handleRequest(req);
      },
    });
    cleanups.push(() => server.stop(true));
    const key = randomHex(8);
    const h = setup({
      mcpServersFor: (session) => {
        seen.sessionIds.push(session.id);
        return [
          {
            name: "vataha",
            transport: "http",
            url: `http://127.0.0.1:${server.port}/mcp/${key}`,
            headers: { Authorization: `Bearer ${key}` },
          },
        ];
      },
    });
    const session = h.create();
    expect((await promptTurn(h, session.id, 'mcp:echo {"text":"hi"}')).status).toBe("completed");
    expect(texts(h.items(session.id)).at(-1)).toBe("mcp:echo -> echo hi");
    expect(ofKind(h.items(session.id), "tool_call")[0]).toMatchObject({
      title: "mcp: echo",
      status: "completed",
    });
    expect(seen.sessionIds).toEqual([session.id]);
    expect(seen.auth).toContain(`Bearer ${key}`);
  }, 20_000);
});

describe("permission policy", () => {
  const withPolicy = (answer: "allow" | "deny" | "ask") => {
    const calls: Parameters<PermissionPolicy["decide"]>[0][] = [];
    const h = setup({
      permissionPolicy: {
        decide(input) {
          calls.push(input);
          return answer;
        },
      },
    });
    return { h, calls };
  };

  test("allow answers the engine without asking and says so", async () => {
    const { h, calls } = withPolicy("allow");
    const session = h.create({ agentId: "agent000001" });
    expect((await promptTurn(h, session.id, "permission: Edit x")).status).toBe("completed");
    expect(calls).toEqual([
      {
        sessionId: session.id,
        taskId: null,
        agentId: "agent000001",
        request: {
          kind: "edit",
          title: "Edit x",
          name: "Edit x",
          command: ["edit", "Edit x"],
          paths: [join(session.cwd, "fake.txt")],
        },
      },
    ]);
    const items = h.items(session.id);
    expect(ofKind(items, "permission")).toHaveLength(0);
    expect(ofKind(items, "notice")[0]).toMatchObject({
      level: "info",
      text: "Allowed by rule: Edit x",
    });
    expect(texts(items).at(-1)).toBe("permission: allow-once");
  }, 20_000);

  test("a rule on a tool's real name applies when the engine titles it for display", async () => {
    const calls: Parameters<PermissionPolicy["decide"]>[0][] = [];
    const h = setup({
      permissionPolicy: {
        decide(input) {
          calls.push(input);
          return input.request.name === "mcp__crew__propose_setup" ? "allow" : "ask";
        },
      },
    });
    const session = h.create();
    expect((await promptTurn(h, session.id, "mcp-permission: crew propose_setup")).status).toBe(
      "completed",
    );
    expect(calls[0]?.request).toEqual({
      kind: "other",
      title: "crew: propose_setup",
      name: "mcp__crew__propose_setup",
      command: null,
      paths: [],
    });
    const items = h.items(session.id);
    expect(ofKind(items, "notice")[0]?.text).toBe("Allowed by rule: crew: propose_setup");
    expect(texts(items).at(-1)).toBe("permission: allow-once");
  }, 20_000);

  test("deny refuses with the engine's reject option, even with autonomy free", async () => {
    const { h } = withPolicy("deny");
    const session = h.create({ autonomy: "free" });
    await promptTurn(h, session.id, "permission: Delete y");
    const items = h.items(session.id);
    expect(ofKind(items, "permission")).toHaveLength(0);
    expect(ofKind(items, "notice")[0]).toMatchObject({
      level: "warning",
      text: "Refused by rule: Delete y",
    });
    expect(texts(items).at(-1)).toBe("permission: reject");
  }, 20_000);

  test("ask leaves the request to the user", async () => {
    const { h, calls } = withPolicy("ask");
    const session = h.create();
    const turn = await h.sessions.prompt(session.id, {
      text: "permission: Move z",
      origin: "user",
    });
    const asked = await until(() => ofKind(h.items(session.id), "permission")[0]);
    expect(asked.status).toBe("pending");
    expect(calls).toHaveLength(1);
    h.sessions.answerPermission(asked.requestId, "allow-once");
    if ("turnId" in turn) await h.ended(turn.turnId);
    expect(ofKind(h.items(session.id), "notice")).toHaveLength(0);
  }, 20_000);
});

describe("request routes", () => {
  test("answer permissions and questions over HTTP", async () => {
    const h = setup();
    const token = randomHex();
    const server = startServer({
      port: 0,
      token,
      routes: sessionRoutes({ sessions: h.sessions }),
      hub: createWsHub({ bus: h.bus, token }),
      uiDir: null,
      devUiOrigin: null,
    });
    cleanups.push(() => server.stop(true));
    const post = (path: string, body: unknown) =>
      fetch(`http://127.0.0.1:${server.port}${path}`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });

    const session = h.create();
    const turn = await h.sessions.prompt(session.id, { text: "permission: Edit", origin: "user" });
    const asked = await until(() => ofKind(h.items(session.id), "permission")[0]);
    expect(
      (await post(`/api/permissions/${asked.requestId}/answer`, { optionId: "bad" })).status,
    ).toBe(400);
    expect((await post(`/api/permissions/${asked.requestId}/answer`, {})).status).toBe(400);
    const ok = await post(`/api/permissions/${asked.requestId}/answer`, { optionId: "allow-once" });
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ ok: true });
    expect(
      (await post(`/api/permissions/${asked.requestId}/answer`, { optionId: null })).status,
    ).toBe(409);
    expect((await post("/api/permissions/unknown00000/answer", { optionId: null })).status).toBe(
      404,
    );
    if ("turnId" in turn) await h.ended(turn.turnId);

    const answer = h.sessions.askUser(session.id, { text: "Name?", options: [] });
    const question = await until(() => ofKind(h.items(session.id), "question")[0]);
    expect(
      (await post(`/api/questions/${question.requestId}/answer`, { answer: " " })).status,
    ).toBe(400);
    expect(
      (await post(`/api/questions/${question.requestId}/answer`, { answer: "Ada" })).status,
    ).toBe(200);
    expect(await answer).toBe("Ada");
  }, 20_000);
});

test("a cached account status cannot launch or resume with a removed root", async () => {
  for (const resume of [false, true]) {
    const h = setup();
    const account = h.engines.addAccount({ engineId: "fake", name: "Work", command: null });
    await h.engines.refresh(account.id);
    const session = h.create({ engineId: account.id });
    if (resume) {
      expect((await promptTurn(h, session.id, "reply: first")).status).toBe("completed");
      await h.restart();
    }
    rmSync(account.account?.directory ?? "", { recursive: true });
    expect((await promptTurn(h, session.id, "reply: must not launch")).status).toBe("failed");
    expect(
      h
        .items(session.id)
        .filter((item) => item.kind === "notice")
        .map((item) => item.text)
        .join(" "),
    ).toContain("Restore its private folder");
  }
});

test("plan consent is explicit even in free mode and bound to the displayed text", async () => {
  const h = setup();
  const session = h.create({ autonomy: "free" });
  const turn = await h.sessions.prompt(session.id, {
    text: "plan-review: Change the login form",
    origin: "user",
  });
  const permission = await until(() => ofKind(h.items(session.id), "permission")[0]);
  expect(permission.planReview).toEqual({ text: "Change the login form", revision: 0 });
  expect(() => h.sessions.answerPermission(permission.requestId, "approve")).toThrow(
    "changed since",
  );
  expect(() =>
    h.sessions.answerPermission(permission.requestId, "approve", {
      expectedRevision: 0,
      expectedPlanText: "Different plan",
    }),
  ).toThrow("plan changed");
  h.sessions.answerPermission(permission.requestId, "reject", {
    expectedRevision: 0,
    expectedPlanText: permission.planReview?.text,
  });
  if ("turnId" in turn) await h.ended(turn.turnId);
  expect(texts(h.items(session.id))).toContain("reject");
});

test("native subagent messages retain their own conversation and survive reload", async () => {
  const h = setup();
  const session = h.create();
  const turn = await h.sessions.prompt(session.id, {
    text: "reply: Parent\nsubagent: Child response\nreply: Parent again",
    origin: "user",
  });
  if ("turnId" in turn) await h.ended(turn.turnId);
  await h.restart();
  const items = h.items(session.id);
  const child = items.find(
    (item) => item.kind === "agent_message" && item.text === "Child response",
  );
  expect(child?.nativeSessionId).toBeDefined();
  expect(
    items.find(
      (item) => item.nativeSessionId === child?.nativeSessionId && item.kind === "user_message",
    ),
  ).toMatchObject({ text: "Inspect the repository", queued: false });
  expect(
    items.filter(
      (item) => item.nativeSessionId === child?.nativeSessionId && item.kind === "agent_message",
    ),
  ).toHaveLength(2);
  expect(
    items.flatMap((item) =>
      !item.nativeSessionId && item.kind === "agent_message" ? [item.text] : [],
    ),
  ).toEqual(["Parent", "Parent again"]);
});

test("a changed plan reloads before approval and an unreadable plan is rejected", async () => {
  const h = setup();
  const session = h.create({ autonomy: "free" });
  const turn = await h.sessions.prompt(session.id, {
    text: "plan-review-update: Fix login",
    origin: "user",
  });
  const permission = await until(() => ofKind(h.items(session.id), "permission")[0]);
  await until(() => ofKind(h.items(session.id), "tool_call").find((item) => item.revision === 1));
  expect(() =>
    h.sessions.answerPermission(permission.requestId, "approve", {
      expectedRevision: 0,
      expectedPlanText: "Fix login",
    }),
  ).toThrow("changed since");
  const refreshed = ofKind(h.items(session.id), "permission")[0];
  expect(refreshed?.planReview).toEqual({ text: "Fix login (revised)", revision: 1 });
  h.sessions.answerPermission(permission.requestId, "approve", {
    expectedRevision: refreshed?.planReview?.revision,
    expectedPlanText: refreshed?.planReview?.text,
  });
  if ("turnId" in turn) await h.ended(turn.turnId);
  expect(texts(h.items(session.id))).toContain("approve");
  await promptTurn(h, session.id, "plan-review:");
  expect(texts(h.items(session.id))).toContain("reject");
  expect(
    ofKind(h.items(session.id), "notice").some((item) => item.text.includes("readable plan")),
  ).toBe(true);
});

test("provider limits become typed notices with only explicit reset times", async () => {
  const h = setup();
  const session = h.create();
  const turn = await promptTurn(h, session.id, "fail: usage limit resets at 2026-12-12T09:00:00Z");
  expect(turn.status).toBe("failed");
  expect(
    h.items(session.id).find((item) => item.kind === "notice" && item.level === "error"),
  ).toMatchObject({ providerLimit: { resetAt: Date.parse("2026-12-12T09:00:00Z") } });
});

test("a provider limit holds queued messages until recovery releases them", async () => {
  const h = setup();
  const session = h.create();
  const started = await h.sessions.prompt(session.id, {
    text: "delay: 60\nfail: HTTP 429",
    origin: "user",
  });
  if (!("turnId" in started)) throw new Error("Expected a turn");
  await h.sessions.prompt(session.id, { text: "reply: later", origin: "user" });
  await h.ended(started.turnId);
  expect(h.sessions.isBusy(session.id)).toBe(false);
  expect(h.sessions.queuedTexts(session.id)).toEqual(["reply: later"]);
  expect(
    h.db
      .query<{ held: number }, [string]>("SELECT held FROM session_prompts WHERE session_id=?1")
      .get(session.id)?.held,
  ).toBe(1);
  expect(h.sessions.release(session.id)).toBe(true);
  await until(() =>
    listTurns(h.db, session.id).some(
      (turn) => turn.id !== started.turnId && turn.status === "completed",
    ),
  );
});
