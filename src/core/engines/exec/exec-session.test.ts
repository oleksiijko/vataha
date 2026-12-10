import { afterEach, describe, expect, test } from "bun:test";
import { rmSync } from "node:fs";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import type { ExecAdapterId, Item, ItemOfKind, Session, Turn } from "@shared/contracts";
import { randomHex } from "@shared/ids";
import { z } from "zod";
import { createBus } from "../../bus";
import { openDatabase } from "../../db/db";
import { getSession, getTurn } from "../../db/rows";
import {
  createSessionManager,
  type SessionManagerDeps,
  type SessionManagerService,
} from "../../sessions/session-manager";
import type { CreateSessionInput } from "../../sessions/types";
import { makeTempDir } from "../../testing";
import { EXEC_CATALOGS } from "../catalog";
import { createEngineRegistry, FAKE_CLI_PATH, fakeExecEngine } from "../registry";
import type { EngineRegistry } from "../types";
import { ExecSession } from "./exec-session";

const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

function tempDir(): string {
  const dir = makeTempDir();
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

async function until<T>(read: () => T | null | undefined | false, ms = 15_000): Promise<T> {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = read();
    if (value) return value;
    if (Date.now() > deadline) throw new Error("Timed out waiting");
    await Bun.sleep(10);
  }
}

interface Harness {
  engines: EngineRegistry;
  sessions: SessionManagerService;
  create(input?: Partial<CreateSessionInput>): Session;
  items(sessionId: string): Item[];
  turn(sessionId: string, text: string): Promise<Turn>;
  ended(turnId: string): Promise<Turn>;
  engineSessionId(sessionId: string): string | null;
}

function setup(adapter: ExecAdapterId, overrides: Partial<SessionManagerDeps> = {}): Harness {
  const db = openDatabase(tempDir());
  cleanups.push(() => db.close());
  const bus = createBus();
  const engines = createEngineRegistry({ db, bus, builtins: [fakeExecEngine(adapter)] });
  const sessions = createSessionManager({ db, bus, engines, ...overrides });
  cleanups.push(() => sessions.stopAll());
  const ended = (turnId: string) =>
    until(() => {
      const turn = getTurn(db, turnId);
      return turn && turn.status !== "running" ? turn : null;
    });
  return {
    engines,
    sessions,
    create: (input = {}) =>
      sessions.create({
        kind: "task",
        taskId: null,
        engineId: `fake-${adapter}`,
        cwd: tempDir(),
        model: null,
        engineMode: null,
        autonomy: "free",
        role: "crew",
        preamble: null,
        ...input,
      }),
    items: (sessionId) => sessions.pageItems(sessionId, { limit: 500 }).items,
    ended,
    async turn(sessionId, text) {
      const started = await sessions.prompt(sessionId, { text, origin: "user" });
      if (!("turnId" in started)) throw new Error("expected the prompt to start a turn");
      return ended(started.turnId);
    },
    engineSessionId: (sessionId) => getSession(db, sessionId)?.engineSessionId ?? null,
  };
}

const ofKind = <K extends Item["kind"]>(items: Item[], kind: K) =>
  items.filter((i): i is ItemOfKind<K> => i.kind === kind);
const answers = (items: Item[]) => ofKind(items, "agent_message").map((i) => i.text);
const notices = (items: Item[]) => ofKind(items, "notice").map((i) => i.text);

const ADAPTERS: ExecAdapterId[] = ["codex", "gemini", "cursor", "antigravity"];

describe.each(ADAPTERS)("the %s command line through the session manager", (adapter) => {
  test("answers, runs tools and continues its own session on the next turn", async () => {
    const h = setup(adapter);
    const session = h.create();
    const first = await h.turn(session.id, "tool: build\ntool-fail: lint\nreply: hello there");
    expect(first.status).toBe("completed");
    const items = h.items(session.id);
    // Streamed fragments end up as one message.
    expect(answers(items)).toEqual(["hello there"]);
    expect(ofKind(items, "tool_call").map((t) => t.status)).toEqual(["completed", "failed"]);
    const id = h.engineSessionId(session.id);
    expect(id).toBeTruthy();

    await h.turn(session.id, "echo-session");
    expect(answers(h.items(session.id)).at(-1)).toBe(`session ${id} resumed=true`);
    expect(h.engineSessionId(session.id)).toBe(id);
  }, 30_000);

  test("a failed turn carries the CLI's own message", async () => {
    const h = setup(adapter);
    const session = h.create();
    const turn = await h.turn(session.id, "fail: quota is gone");
    expect(turn.status).toBe("failed");
    expect(notices(h.items(session.id)).join("\n")).toContain("quota is gone");
  }, 20_000);

  test("a CLI that dies without a result reports its exit and stderr", async () => {
    const h = setup(adapter);
    const session = h.create();
    const turn = await h.turn(session.id, "crash");
    expect(turn.status).toBe("failed");
    const text = notices(h.items(session.id)).join("\n");
    expect(text).toContain("exited with code 3");
    expect(text).toContain("crashing on request");
  }, 20_000);

  test("cancel stops the turn's process", async () => {
    const h = setup(adapter);
    const session = h.create();
    const started = await h.sessions.prompt(session.id, { text: "delay: 30000", origin: "user" });
    if (!("turnId" in started)) throw new Error("expected a turn");
    await Bun.sleep(500);
    const before = Date.now();
    await h.sessions.cancel(session.id);
    expect(Date.now() - before).toBeLessThan(8_000);
    expect((await h.ended(started.turnId)).status).toBe("cancelled");
  }, 30_000);
});

describe("command-line engine details", () => {
  test("codex: usage lands on the turn; Ask first runs read-only", async () => {
    const h = setup("codex");
    const session = h.create({ autonomy: "ask" });
    const turn = await h.turn(session.id, "echo-argv");
    expect(turn.usage).toEqual({
      inputTokens: 10,
      outputTokens: 5,
      totalTokens: 15,
      cachedReadTokens: 4,
    });
    expect(answers(h.items(session.id)).at(-1)).toContain('"read-only"');
  }, 20_000);

  test("codex: an effort the model does not take falls back, with a notice", async () => {
    const h = setup("codex");
    const session = h.create({ model: "gpt-6-luna", engineMode: "ultra" });
    await h.turn(session.id, "echo-argv");
    expect(notices(h.items(session.id)).join("\n")).toContain('does not take the effort "ultra"');
    expect(answers(h.items(session.id)).at(-1)).toContain('model_reasoning_effort=\\"high\\"');
  }, 20_000);

  test("a model newer than the installed CLI is refused with an upgrade hint", async () => {
    const opening = ExecSession.open({
      label: "Codex",
      launch: { command: process.execPath, args: [FAKE_CLI_PATH], adapter: "codex" },
      version: "codex-cli 0.150.0",
      models: EXEC_CATALOGS.codex.models,
      cwd: tempDir(),
      mcpServers: [],
      resumeId: null,
      model: "gpt-6.1-sol",
      mode: null,
      autonomy: "free",
      handlers: {
        onEvent: () => {},
        onPermission: async () => null,
        onExit: () => {},
        onSessionId: () => {},
      },
    });
    await expect(opening).rejects.toThrow(
      "GPT-6.1 Sol needs Codex 0.159.0 or newer; this one is codex-cli 0.150.0. Upgrade: ",
    );
  });

  test("a prompt too long for the command line is refused, not cut", async () => {
    const h = setup("cursor");
    const session = h.create();
    const turn = await h.turn(session.id, `reply: ${"x".repeat(140_000)}`);
    expect(turn.status).toBe("failed");
    expect(notices(h.items(session.id)).join("\n")).toContain("too long");
  }, 20_000);

  test("the engine reports its driver and capabilities", () => {
    const codex = setup("codex").engines.get("fake-codex");
    expect(codex).toMatchObject({ driver: "exec", asksPermission: false, mcp: true });
    expect(codex?.modeSupport["gpt-6-luna"]).not.toContain("ultra");
    expect(codex?.models.map((m) => m.id)).toContain("gpt-6.1-sol");
    expect(setup("cursor").engines.get("fake-cursor")?.mcp).toBe(false);
    expect(setup("gemini").engines.get("fake-gemini")?.modes).toEqual([]);
  });

  describe.each(["codex", "gemini"] as const)("%s: Vataha's MCP server", (adapter) => {
    test("is handed to this invocation only, with the key kept out of the arguments", async () => {
      const auth: (string | null)[] = [];
      const server = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        async fetch(req) {
          auth.push(req.headers.get("authorization"));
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
      const h = setup(adapter, {
        mcpServersFor: () => [
          {
            name: "vataha",
            transport: "http",
            url: `http://127.0.0.1:${server.port}/mcp`,
            headers: { Authorization: `Bearer ${key}` },
          },
        ],
      });
      const session = h.create();
      const turn = await h.turn(session.id, 'mcp: echo {"text":"hi"}\necho-argv');
      expect(turn.status).toBe("completed");
      const answer = answers(h.items(session.id)).at(-1) ?? "";
      expect(answer).toContain("mcp:echo -> echo hi");
      expect(answer).not.toContain(key);
      expect(auth).toContain(`Bearer ${key}`);
    }, 30_000);
  });
});
