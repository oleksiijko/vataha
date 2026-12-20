import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import type { ExecAdapterId, Item, ItemOfKind, Session, Turn } from "@shared/contracts";
import { newId, randomHex } from "@shared/ids";
import { z } from "zod";
import { createBus } from "../../bus";
import { type Db, openDatabase } from "../../db/db";
import { getSession, getTurn, insertRow, turnToRow } from "../../db/rows";
import { builtinMcpSpec } from "../../mcp/builtin";
import { bunChildArgs, EMPTY_BUN_CONFIG } from "../../platform/bun-child";
import { isProcessRunning } from "../../platform/process";
import {
  createSessionManager,
  markInterruptedTurns,
  type SessionManagerDeps,
  type SessionManagerService,
} from "../../sessions/session-manager";
import type { CreateSessionInput } from "../../sessions/types";
import { makeTempDir, untrustedFolder } from "../../testing";
import { EXEC_CATALOGS } from "../catalog";
import { createEngineRegistry, FAKE_AGENT_PATH, FAKE_CLI_PATH, fakeExecEngine } from "../registry";
import type { EngineRegistry } from "../types";
import { codexMcp } from "./codex";
import { ExecSession } from "./exec-session";

const LAUNCH_STDIO = join(import.meta.dir, "launch-stdio.ts");

test("command-line accounts use their private home on every turn", async () => {
  const h = setup("codex", {
    launchExtras: () => ({ args: [], env: { HOME: "wrong-home", CODEX_API_KEY: "fixture-key" } }),
  });
  const account = h.engines.addAccount({ engineId: "fake-codex", name: "Work", command: null });
  const session = h.create({ engineId: account.id });
  for (let turn = 0; turn < 2; turn++) {
    expect((await h.turn(session.id, "echo-var: HOME\necho-var: CODEX_API_KEY")).status).toBe(
      "completed",
    );
  }
  const replies = h.items(session.id).filter((item) => item.kind === "agent_message");
  expect(replies).toHaveLength(2);
  for (const reply of replies)
    expect(reply.text).toBe(`env:HOME=${account.account?.directory}\nenv:CODEX_API_KEY unset`);
});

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
  db: Db;
  dataDir: string;
  engines: EngineRegistry;
  sessions: SessionManagerService;
  create(input?: Partial<CreateSessionInput>): Session;
  /** A new manager over the same database, as after a core restart (turns still running are interrupted). */
  restart(): Promise<SessionManagerService>;
  items(sessionId: string): Item[];
  turn(sessionId: string, text: string): Promise<Turn>;
  ended(turnId: string): Promise<Turn>;
  engineSessionId(sessionId: string): string | null;
  /** Leaves a turn `running` in the database, as a core that died in the middle of it would. */
  leaveRunningTurn(sessionId: string): Turn;
}

function setup(
  adapter: ExecAdapterId,
  overrides: Partial<SessionManagerDeps> = {},
  builtin = fakeExecEngine(adapter),
): Harness {
  const dataDir = tempDir();
  const db = openDatabase(dataDir);
  cleanups.push(() => db.close());
  const bus = createBus();
  const engines = createEngineRegistry({ db, bus, builtins: [builtin] });
  cleanups.push(() => engines.dispose());
  const make = () => {
    const manager = createSessionManager({ db, bus, engines, dataDir, ...overrides });
    cleanups.push(() => manager.stopAll());
    return manager;
  };
  const ended = (turnId: string) =>
    until(() => {
      const turn = getTurn(db, turnId);
      return turn && turn.status !== "running" ? turn : null;
    });
  const harness: Harness = {
    db,
    dataDir,
    engines,
    sessions: make(),
    create: (input = {}) =>
      harness.sessions.create({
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
    async restart() {
      await harness.sessions.stopAll();
      harness.sessions = make();
      markInterruptedTurns(db, bus);
      return harness.sessions;
    },
    items: (sessionId) => harness.sessions.pageItems(sessionId, { limit: 500 }).items,
    ended,
    async turn(sessionId, text) {
      const started = await harness.sessions.prompt(sessionId, { text, origin: "user" });
      if (!("turnId" in started)) throw new Error("expected the prompt to start a turn");
      return ended(started.turnId);
    },
    engineSessionId: (sessionId) => getSession(db, sessionId)?.engineSessionId ?? null,
    leaveRunningTurn(sessionId) {
      const turn: Turn = {
        id: newId(),
        sessionId,
        origin: "user",
        status: "running",
        stopReason: null,
        wakeDepth: 0,
        usage: null,
        startedAt: Date.now(),
        endedAt: null,
      };
      insertRow(db, "turns", turnToRow(turn));
      return turn;
    },
  };
  return harness;
}

const ofKind = <K extends Item["kind"]>(items: Item[], kind: K) =>
  items.filter((i): i is ItemOfKind<K> => i.kind === kind);
const answers = (items: Item[]) => ofKind(items, "agent_message").map((i) => i.text);
const notices = (items: Item[]) => ofKind(items, "notice").map((i) => i.text);

const GEMINI_REFUSED =
  "Google no longer serves this account type through Gemini CLI, so switch this agent to the Antigravity engine.";

const ADAPTERS: ExecAdapterId[] = ["codex", "gemini", "cursor", "antigravity"];

describe.each(ADAPTERS)("the %s command line's arguments", (adapter) => {
  test("hold neither the MCP key nor a connection's secret", async () => {
    const key = randomHex(16);
    const h = setup(adapter, {
      mcpServersFor: () => [
        builtinMcpSpec("http://127.0.0.1:9", key),
        {
          name: "github",
          transport: "http",
          url: "https://api.example.com/mcp",
          headers: { Authorization: "Bearer ghp_EXAMPLESECRET" },
        },
        {
          name: "db",
          transport: "stdio",
          command: "pg-mcp",
          args: [],
          env: { PGPASSWORD: "hunter2hunter2" },
        },
      ],
    });
    const session = h.create();
    expect((await h.turn(session.id, "echo-argv")).status).toBe("completed");
    const argv = answers(h.items(session.id)).at(-1) ?? "";
    expect(argv).toStartWith("[");
    for (const secret of [key, "ghp_EXAMPLESECRET", "hunter2hunter2"]) {
      expect(argv).not.toContain(secret);
    }
  }, 20_000);
});

describe.each(["codex", "gemini"] as const)("%s: a long final answer", (adapter) => {
  test("arrives whole, though the CLI exits as soon as it printed it", async () => {
    const h = setup(adapter);
    const session = h.create();
    const bytes = 1_000_000;
    const expected = "0123456789".repeat(bytes / 10);
    for (let run = 0; run < 3; run++) {
      expect((await h.turn(session.id, `reply-bytes: ${bytes}`)).status).toBe("completed");
      const answer = answers(h.items(session.id)).at(-1) ?? "";
      expect(answer.length).toBe(bytes);
      expect(answer === expected).toBe(true);
    }
  }, 60_000);
});

describe.each(["codex", "gemini"] as const)("%s: a connection's variables", (adapter) => {
  test("never reach the CLI under their real names; Codex keeps the hidden ones from commands", async () => {
    // Names and values no machine has (CI runners set PGPASSWORD, for one).
    const name = `CONN_${randomHex(6).toUpperCase()}`;
    const secret = `value-${randomHex(16)}`;
    const path = `/opt/${randomHex(6)}/bin`;
    const h = setup(adapter, {
      mcpServersFor: () => [
        {
          name: "db",
          transport: "stdio",
          command: "pg-mcp",
          args: [],
          env: { [name]: secret, PATH: path },
        },
      ],
    });
    const session = h.create();
    expect((await h.turn(session.id, "echo-env")).status).toBe("completed");
    const dump = answers(h.items(session.id)).at(-1) ?? "";
    // A cut answer shows here as itself, rather than as a JSON syntax error.
    expect(dump.slice(-40)).toEndWith("}");
    const seen = JSON.parse(dump) as Record<string, string>;
    expect(seen[name]).toBeUndefined();
    // Only a hidden name may carry a connection's value, and Codex keeps even those out.
    const leaked = Object.entries(seen).filter(
      ([key, value]) =>
        (value.includes(secret) || value.includes(path)) && !key.startsWith("VATAHA_MCP_TOKEN_"),
    );
    expect(leaked).toEqual([]);
    if (adapter === "codex") {
      expect(Object.keys(seen).filter((key) => key.startsWith("VATAHA_MCP"))).toEqual([]);
    }
    expect(seen.PATH ?? seen.Path).toBeDefined();
  }, 20_000);
});

test("codex under Ask first says once that a connection's tools are refused", async () => {
  const h = setup("codex", {
    mcpServersFor: () => [
      builtinMcpSpec("http://127.0.0.1:9", randomHex(16)),
      { name: "github", transport: "http", url: "https://api.example.com/mcp" },
    ],
  });
  const session = h.create({ autonomy: "ask" });
  await h.turn(session.id, "reply: one");
  await h.turn(session.id, "reply: two");
  expect(notices(h.items(session.id)).filter((n) => n.includes("github"))).toEqual([
    'Under "Ask first", Codex refuses the tools of github when it runs from its command line: the agent must work freely to use them on this engine.',
  ]);
}, 20_000);

test("a session keeps the driver it was created with; a new one takes the new driver", async () => {
  const exec = fakeExecEngine("codex");
  const dual = {
    ...exec,
    definition: {
      ...exec.definition,
      launch: { command: process.execPath, args: [FAKE_AGENT_PATH] },
      drivers: ["exec" as const, "acp" as const],
    },
  };
  const h = setup("codex", {}, dual);
  const before = h.create();
  expect((await h.turn(before.id, "reply: from exec")).status).toBe("completed");
  const thread = h.engineSessionId(before.id);
  h.engines.setDriver("fake-codex", "acp", 1);
  await h.sessions.stop(before.id);
  expect((await h.turn(before.id, "echo-argv")).status).toBe("completed");
  expect(answers(h.items(before.id)).at(-1)).toContain('"resume"');
  expect(h.engineSessionId(before.id)).toBe(thread);
  const after = h.create();
  expect((await h.turn(after.id, "echo-argv")).status).toBe("completed");
  expect(answers(h.items(after.id)).at(-1)).not.toStartWith("[");
}, 30_000);

// The task folder is the user's repository, maybe an untrusted clone (platform/bun-child.ts).
describe("a Bun that Vataha starts in a task folder", () => {
  test("a CLI started by Vataha's own Bun reads neither the folder's .env nor its bunfig.toml", async () => {
    const { dir, marker } = untrustedFolder();
    dirs.push(dir);
    const h = setup("codex");
    const session = h.create({ cwd: dir });
    expect((await h.turn(session.id, "echo-var: VATAHA_TEST_DOTENV")).status).toBe("completed");
    expect(answers(h.items(session.id)).at(-1)).toBe("env:VATAHA_TEST_DOTENV unset");
    expect(existsSync(marker)).toBe(false);
  }, 20_000);

  test("an empty config removed between turns is written again before the next", async () => {
    const h = setup("codex");
    const session = h.create();
    expect((await h.turn(session.id, "reply: one")).status).toBe("completed");
    rmSync(join(h.dataDir, EMPTY_BUN_CONFIG));
    expect((await h.turn(session.id, "reply: two")).status).toBe("completed");
    expect(existsSync(join(h.dataDir, EMPTY_BUN_CONFIG))).toBe(true);
  }, 20_000);

  test("the launcher of a stdio connection reads neither the folder's .env nor its bunfig.toml", async () => {
    const { dir, marker } = untrustedFolder();
    dirs.push(dir);
    const bunArgs = bunChildArgs(tempDir());
    // The connection itself is the user's command; here one that reads neither, so whatever
    // reaches it came through the launcher.
    const script = "console.log(process.env.VATAHA_TEST_DOTENV ?? 'unset')";
    const mcp = codexMcp(
      [
        {
          name: "db",
          transport: "stdio",
          command: process.execPath,
          args: [...bunArgs, "-e", script],
          // Exercise the empty mapping list that used to lose its separator in Bun.
          env: {},
        },
      ],
      "free",
      bunArgs,
    );
    const setting = (field: string): unknown => {
      const prefix = `mcp_servers.db.${field}=`;
      const arg = mcp.args.find((a) => a.startsWith(prefix));
      if (!arg) throw new Error(`no ${field} override`);
      return JSON.parse(arg.slice(prefix.length));
    };
    const command = setting("command");
    const args = setting("args");
    if (typeof command !== "string" || !Array.isArray(args)) throw new Error("bad overrides");
    // As Codex starts it: in the task folder.
    const child = Bun.spawn([command, ...args.map(String)], {
      cwd: dir,
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
    });
    expect((await new Response(child.stdout).text()).trim()).toBe("unset");
    expect(await child.exited).toBe(0);
    expect(existsSync(marker)).toBe(false);
  }, 20_000);
});

describe("launch-stdio", () => {
  test("starts a connection with no variables and preserves its arguments", async () => {
    const child = Bun.spawn(
      [
        process.execPath,
        LAUNCH_STDIO,
        "--env",
        "--",
        process.execPath,
        "-e",
        "process.stdout.write(JSON.stringify(process.argv.slice(1)))",
        "--",
        "space here",
        "--flag",
      ],
      { stdin: "ignore", stdout: "pipe", stderr: "pipe" },
    );
    const [out, error, code] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    expect(error).toBe("");
    expect(code).toBe(0);
    expect(JSON.parse(out)).toEqual(["space here", "--flag"]);
  });

  test("gives the server its variables under their real names and drops the hidden ones", async () => {
    const script =
      "process.stdout.write(JSON.stringify({ env: process.env, input: await Bun.stdin.text() }))";
    const child = Bun.spawn(
      [
        process.execPath,
        LAUNCH_STDIO,
        "--env",
        "PGPASSWORD=VATAHA_MCP_TOKEN_2_0",
        "EMPTY=VATAHA_MCP_TOKEN_2_9",
        "--",
        process.execPath,
        "-e",
        script,
      ],
      {
        env: { ...process.env, VATAHA_MCP_TOKEN_2_0: "hunter2hunter2" },
        stdin: "pipe",
        stdout: "pipe",
        stderr: "pipe",
      },
    );
    child.stdin.write("ping");
    await child.stdin.end();
    const out = JSON.parse(await new Response(child.stdout).text()) as {
      env: Record<string, string>;
      input: string;
    };
    expect(await child.exited).toBe(0);
    expect(out.env.PGPASSWORD).toBe("hunter2hunter2");
    expect(out.env.VATAHA_MCP_TOKEN_2_0).toBeUndefined();
    expect(out.env.EMPTY).toBeUndefined();
    expect(out.input).toBe("ping");
  }, 20_000);
});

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
    // What the CLI reported it spent before failing is kept (Gemini and Antigravity say).
    if (adapter === "gemini" || adapter === "antigravity") {
      expect(turn.usage?.inputTokens).toBe(10);
    }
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

  test("a CLI that exits printing nothing fails, saying what it was given", async () => {
    const h = setup(adapter);
    const session = h.create();
    const turn = await h.turn(session.id, "silent");
    expect(turn.status).toBe("failed");
    const text = notices(h.items(session.id)).join("\n");
    expect(text).toContain("exited with code 0 without printing anything Vataha understands");
    // The fake runs on the core's own Bun, so the Bun arguments come first.
    const bun = [process.execPath, ...bunChildArgs(h.dataDir), FAKE_CLI_PATH];
    expect(text).toContain(`It ran: ${bun.map((arg) => JSON.stringify(arg)).join(" ")} `);
    expect(text).toContain(
      adapter === "codex" || adapter === "gemini"
        ? "the message went to its input: 6 bytes, 6 written, input closed"
        : "the message (6 bytes) went as an argument",
    );
    // A message on the command line is not repeated in the error.
    if (adapter === "cursor" || adapter === "antigravity") expect(text).toContain("<the message>");
    expect(text).toContain("Its error output began: (nothing)");
  }, 20_000);

  test("the turn ends with the CLI's exit, not with a helper that holds its output", async () => {
    const h = setup(adapter);
    const session = h.create();
    const started = Date.now();
    const turn = await h.turn(session.id, "leave-child: 8000\nreply: done\nafter-done: AFTER");
    expect(turn.status).toBe("completed");
    expect(Date.now() - started).toBeLessThan(5_000);
    const said = answers(h.items(session.id)).join("\n");
    expect(said).not.toContain("AFTER");
    // Stopped with the CLI's group on macOS and Linux; on Windows it ends on its own.
    const pid = Number(/left (\d+)/.exec(said)?.[1]);
    await until(() => !isProcessRunning(pid), process.platform === "win32" ? 15_000 : 3_000);
  }, 30_000);

  test("a session the CLI lost starts over once, preamble first, and says so", async () => {
    const h = setup(adapter);
    const session = h.create({ preamble: "PREAMBLE" });
    expect((await h.turn(session.id, "reply: one")).status).toBe("completed");
    const lost = h.engineSessionId(session.id);
    expect(lost).not.toBeNull();
    const turn = await h.turn(session.id, "lost-session\necho-session\necho-prompt");
    expect(turn.status).toBe("completed");
    const said = answers(h.items(session.id)).at(-1) ?? "";
    expect(said).toContain("resumed=false");
    expect(said).toContain("PREAMBLE");
    expect(h.engineSessionId(session.id)).not.toBe(lost);
    expect(notices(h.items(session.id))).toEqual([
      "The engine could not continue its earlier session, so this turn started a new one.",
    ]);
    // The new session goes on.
    expect((await h.turn(session.id, "echo-session")).status).toBe("completed");
    expect(answers(h.items(session.id)).at(-1)).toContain("resumed=true");
    // Once per turn: a fresh session that fails too is reported as usual.
    expect((await h.turn(session.id, "lost-session\ncrash")).status).toBe("failed");
    expect(
      notices(h.items(session.id)).filter((n) => n.startsWith("The engine could not")),
    ).toHaveLength(2);
  }, 30_000);

  test("stop holds the queue; the held prompt continues the CLI's session after a restart", async () => {
    const h = setup(adapter);
    const session = h.create();
    const first = await h.sessions.prompt(session.id, {
      text: "reply: x\ndelay: 30000",
      origin: "user",
    });
    if (!("turnId" in first)) throw new Error("expected a turn");
    await h.sessions.prompt(session.id, { text: "echo-session", origin: "user" });
    // The CLI names its session as it starts; the turn is still waiting on its delay.
    const id = await until(() => h.engineSessionId(session.id));
    await h.sessions.stop(session.id);
    expect((await h.ended(first.turnId)).status).toBe("cancelled");
    expect(h.sessions.isBusy(session.id)).toBe(false);
    expect(ofKind(h.items(session.id), "user_message").map((i) => i.queued)).toEqual([false, true]);

    const manager = await h.restart();
    expect(await manager.prompt(session.id, { text: "reply: after", origin: "user" })).toEqual({
      queued: true,
    });
    await until(() => answers(h.items(session.id)).includes("after"));
    expect(answers(h.items(session.id))).toContain(`session ${id} resumed=true`);
    expect(h.engineSessionId(session.id)).toBe(id);
  }, 30_000);

  test("a turn the core left running is interrupted, then continued in the CLI's session", async () => {
    const h = setup(adapter);
    const session = h.create();
    const first = await h.turn(session.id, "reply: hello");
    // cursor-agent's result carries no token counts; the others land on the turn.
    if (adapter === "cursor") expect(first.usage).toBeNull();
    else expect(first.usage?.totalTokens).toBe(15);
    const id = h.engineSessionId(session.id);
    const left = h.leaveRunningTurn(session.id);
    await h.restart();
    expect(getTurn(h.db, left.id)?.status).toBe("interrupted");
    await h.turn(session.id, "echo-session");
    expect(answers(h.items(session.id)).at(-1)).toBe(`session ${id} resumed=true`);
  }, 30_000);

  test("the preamble goes first until the CLI has a session to continue", async () => {
    const h = setup(adapter);
    const session = h.create({ preamble: "You are a test." });
    // The CLI exited without a terminal protocol response; retain the input for a decision.
    expect((await h.turn(session.id, "refuse: no account")).status).toBe("failed");
    expect(h.engineSessionId(session.id)).toBeNull();
    const uncertain = ofKind(h.items(session.id), "question").at(-1);
    if (!uncertain) throw new Error("The unacknowledged input needs a resend decision");
    expect(h.sessions.queuedTexts(session.id)).toEqual(["refuse: no account"]);
    h.sessions.answerQuestion(uncertain.requestId, "Discard message");
    await h.turn(session.id, "echo-prompt");
    expect(answers(h.items(session.id)).at(-1)).toBe("You are a test.\n\necho-prompt");
    expect(h.engineSessionId(session.id)).not.toBeNull();
    await h.turn(session.id, "echo-prompt");
    expect(answers(h.items(session.id)).at(-1)).toBe("echo-prompt");
  }, 30_000);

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
  test("codex: Edit workspace survives a second turn", async () => {
    const h = setup("codex");
    const session = h.create({ autonomy: "workspace" });
    for (let i = 0; i < 2; i++) {
      await h.turn(session.id, "echo-argv");
      expect(answers(h.items(session.id)).at(-1)).toContain('"workspace-write"');
    }
  }, 20_000);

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

  test("gemini: an account Google no longer serves reads as one sentence, not a stack", async () => {
    const h = setup("gemini");
    const session = h.create();
    const turn = await h.turn(
      session.id,
      "refuse: IneligibleTierError: This client is no longer supported for Gemini Code Assist for individuals. To continue using Gemini, please migrate to the Antigravity suite of products.",
    );
    expect(turn.status).toBe("failed");
    expect(notices(h.items(session.id))).toEqual([GEMINI_REFUSED]);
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
      bunArgs: () => [],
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

  test("a NUL character in an argument prompt is refused without echoing the message", async () => {
    const h = setup("cursor");
    const session = h.create();
    const turn = await h.turn(session.id, "keep this private\0and this");
    expect(turn.status).toBe("failed");
    const said = notices(h.items(session.id)).join("\n");
    expect(said).toContain("NUL character");
    expect(said).not.toContain("keep this private");
  }, 20_000);

  test("a prompt too long for the command line is refused, not cut", async () => {
    const h = setup("cursor");
    const session = h.create();
    const turn = await h.turn(session.id, `reply: ${"x".repeat(140_000)}`);
    expect(turn.status).toBe("failed");
    expect(notices(h.items(session.id)).join("\n")).toContain("too long");
  }, 20_000);

  test("the engine reports its driver and capabilities", () => {
    const codex = setup("codex").engines.get("fake-codex");
    expect(codex).toMatchObject({ driver: "exec", followsRules: false, mcp: true });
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
      // The error of a turn with no output shows the arguments, never the server's address.
      expect((await h.turn(session.id, "silent")).status).toBe("failed");
      const error = notices(h.items(session.id)).at(-1) ?? "";
      expect(error).toContain("It ran:");
      expect(error).not.toContain(`127.0.0.1:${server.port}/mcp`);
      expect(error).not.toContain(key);
    }, 30_000);
  });
});

test("exec checks an account root again before the next turn in an open session", async () => {
  const h = setup("codex");
  const account = h.engines.addAccount({ engineId: "fake-codex", name: "Work", command: null });
  const session = h.create({ engineId: account.id });
  expect((await h.turn(session.id, "reply: first")).status).toBe("completed");
  // Finish background probes before deleting HOME; Bun's module cache can recreate it.
  await h.engines.refresh(account.id);
  rmSync(account.account?.directory ?? "", { recursive: true });
  expect(existsSync(account.account?.directory ?? "")).toBe(false);
  expect(() => h.engines.validateAccount(account.id)).toThrow("Restore its private folder");
  expect((await h.turn(session.id, "reply: must not launch")).status).toBe("failed");
  expect(
    h
      .items(session.id)
      .filter((item) => item.kind === "notice")
      .map((item) => item.text)
      .join(" "),
  ).toContain("Restore its private folder");
});
