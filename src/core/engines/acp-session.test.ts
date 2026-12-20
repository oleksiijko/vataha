import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { builtinMcpSpec } from "../mcp/builtin";
import { bunChildArgs } from "../platform/bun-child";
import { makeTempDir, untrustedFolder } from "../testing";
import { AcpSession, acpMcpServers, acpStdin, engineEvents } from "./acp-session";
import { builtinEngines, fakeEngine } from "./registry";

const dataDir = makeTempDir();
const folders = [dataDir];
afterAll(() => {
  for (const dir of folders) rmSync(dir, { recursive: true, force: true });
});
const BUN_ARGS = bunChildArgs(dataDir);

test("ACP waits for a pending stdin write and propagates its failure", async () => {
  const pending = Promise.withResolvers<number>();
  // Observe the fixture rejection too, so the broken adapter fails an assertion,
  // rather than aborting unrelated HTTP requests through an unhandled rejection.
  void pending.promise.catch(() => {});
  let flushed = false;
  const writer = acpStdin({
    write: () => pending.promise,
    flush: () => {
      flushed = true;
      return 0;
    },
    end: () => 0,
  }).getWriter();
  const written = writer.write(new Uint8Array([1]));
  const result = written.then(
    () => "written",
    (error: unknown) => error,
  );
  await Promise.resolve();
  const brokenPipe = new Error("EPIPE: child closed stdin before the write finished");
  pending.reject(brokenPipe);
  try {
    expect(await result).toBe(brokenPipe);
    expect(flushed).toBe(false);
  } finally {
    writer.releaseLock();
  }
});

describe("acpMcpServers", () => {
  const specs = [
    {
      name: "vataha",
      transport: "http" as const,
      url: "http://127.0.0.1:1/mcp/k",
      headers: { A: "b" },
    },
    { name: "tool", transport: "stdio" as const, command: "tool", args: ["-x"], env: { K: "v" } },
  ];

  const shimArgs = (server: ReturnType<typeof acpMcpServers>[number] | undefined) => {
    const args = server && "args" in server ? server.args : [];
    expect(args.slice(0, BUN_ARGS.length)).toEqual(BUN_ARGS);
    expect(args[BUN_ARGS.length]).toEndWith(join("src", "cli", "index.ts"));
    return args.slice(BUN_ARGS.length + 1);
  };

  test("passes HTTP servers to engines that support them, and a connection's command as it is", () => {
    expect(acpMcpServers(specs, true, BUN_ARGS)).toEqual([
      {
        type: "http",
        name: "vataha",
        url: "http://127.0.0.1:1/mcp/k",
        headers: [{ name: "A", value: "b" }],
      },
      { name: "tool", command: "tool", args: ["-x"], env: [{ name: "K", value: "v" }] },
    ]);
  });

  test("bridges HTTP servers through the stdio shim otherwise, run by Vataha's own Bun", () => {
    const [shim] = acpMcpServers(specs, false, BUN_ARGS);
    expect(shim).toMatchObject({ name: "vataha", command: process.execPath });
    expect(shimArgs(shim)).toEqual(["mcp-shim", "http://127.0.0.1:1/mcp/k"]);
    expect(shim && "env" in shim ? shim.env : []).toEqual([
      { name: "VATAHA_MCP_HEADERS", value: '{"A":"b"}' },
    ]);
  });

  test("Claude can bridge the built-in server while keeping external connections on HTTP", () => {
    const [builtin, connection] = acpMcpServers(
      [builtinMcpSpec("http://127.0.0.1:1", "private"), ...specs],
      true,
      BUN_ARGS,
      true,
    );
    expect(shimArgs(builtin)).toEqual(["mcp-shim", "http://127.0.0.1:1/mcp"]);
    expect(connection).toMatchObject({ type: "http", url: "http://127.0.0.1:1/mcp/k" });
  });

  test("the shim gets the built-in server's key in a header, not in its arguments", () => {
    const [shim] = acpMcpServers(
      [builtinMcpSpec("http://127.0.0.1:1", "s3cr3tkey")],
      false,
      BUN_ARGS,
    );
    expect(shimArgs(shim)).toEqual(["mcp-shim", "http://127.0.0.1:1/mcp"]);
    expect(shim && "env" in shim ? shim.env : []).toEqual([
      { name: "VATAHA_MCP_HEADERS", value: '{"Authorization":"Bearer s3cr3tkey"}' },
    ]);
  });
});

// The task folder is the user's repository, maybe an untrusted clone (bun-child.ts).
describe("a Bun that Vataha starts in a task folder", () => {
  test("the Claude Code adapter is started by Vataha's own Bun", () => {
    const claude = builtinEngines().find((e) => e.definition.id === "claude-code");
    expect(claude?.definition.launch.command).toBe(process.execPath);
  });

  test("an engine started that way reads neither the folder's .env nor its bunfig.toml", async () => {
    const { dir, marker } = untrustedFolder();
    folders.push(dir);
    const texts: string[] = [];
    // The fake engine has the adapter's launch shape: process.execPath running a script.
    const { session } = await AcpSession.open({
      launch: fakeEngine().definition.launch,
      cwd: dir,
      mcpServers: [],
      resumeId: null,
      model: null,
      mode: null,
      bunArgs: () => BUN_ARGS,
      handlers: {
        onEvent: (event) => {
          if (event.type === "text") texts.push(event.text);
        },
        onPermission: () => Promise.resolve(null),
        onExit: () => {},
      },
    });
    try {
      await session.prompt(["echo-env: VATAHA_TEST_DOTENV"]);
    } finally {
      await session.close();
    }
    expect(texts.join("")).toBe("env:VATAHA_TEST_DOTENV unset");
    expect(existsSync(marker)).toBe(false);
  });

  test("the MCP shim reads neither the folder's .env nor its bunfig.toml", async () => {
    const { dir, marker } = untrustedFolder();
    folders.push(dir);
    const seen: Headers[] = [];
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(req) {
        seen.push(req.headers);
        return new Response("no", { status: 404 });
      },
    });
    try {
      const url = `http://127.0.0.1:${server.port}/mcp`;
      const [shim] = acpMcpServers([{ name: "x", transport: "http", url }], false, BUN_ARGS);
      if (!shim || !("command" in shim)) throw new Error("expected the stdio shim");
      // As an engine starts it: in the task folder, with the server's env on top of its own.
      const proc = Bun.spawn([shim.command, ...shim.args], {
        cwd: dir,
        env: { ...process.env, ...Object.fromEntries(shim.env.map((e) => [e.name, e.value])) },
        stdin: "pipe",
        stdout: "ignore",
        stderr: "ignore",
      });
      const initialize = {
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2025-06-18",
          capabilities: {},
          clientInfo: { name: "test", version: "1" },
        },
      };
      proc.stdin.write(`${JSON.stringify(initialize)}\n`);
      await proc.stdin.flush();
      const deadline = Date.now() + 10_000;
      while (seen.length === 0 && Date.now() < deadline) await Bun.sleep(10);
      await proc.stdin.end();
      await proc.exited;
    } finally {
      await server.stop(true);
    }
    expect(seen.length).toBeGreaterThan(0);
    for (const headers of seen) expect(headers.get("x-from-folder")).toBeNull();
    expect(existsSync(marker)).toBe(false);
  });
});

describe("engineEvents", () => {
  test("maps message chunks, keeping their message id", () => {
    expect(
      engineEvents({
        sessionUpdate: "agent_message_chunk",
        messageId: "m1",
        content: { type: "text", text: "hi", annotations: { priority: 1 } },
      }),
    ).toEqual([{ type: "text", kind: "agent_message", messageId: "m1", text: "hi" }]);
    expect(
      engineEvents({
        sessionUpdate: "agent_thought_chunk",
        content: { type: "resource_link", name: "a.ts", uri: "file:///a.ts" },
      }),
    ).toEqual([
      { type: "text", kind: "agent_thought", messageId: null, text: "[a.ts](file:///a.ts)" },
    ]);
    expect(
      engineEvents({
        sessionUpdate: "user_message_chunk",
        content: { type: "text", text: "echo" },
      }),
    ).toEqual([]);
  });

  test("maps tool calls without protocol metadata", () => {
    expect(
      engineEvents({
        sessionUpdate: "tool_call_update",
        toolCallId: "t1",
        status: "completed",
        content: [
          { type: "content", content: { type: "text", text: "out" }, _meta: { x: 1 } },
          { type: "diff", path: "/a", oldText: null, newText: "b" },
        ],
        locations: [{ path: "/a" }],
      }),
    ).toEqual([
      {
        type: "tool",
        tool: {
          toolCallId: "t1",
          status: "completed",
          content: [
            { type: "content", content: { type: "text", text: "out" } },
            { type: "diff", path: "/a", oldText: null, newText: "b" },
          ],
          locations: [{ path: "/a" }],
        },
      },
    ]);
  });

  test("maps plans, notices and config options; drops the rest", () => {
    expect(
      engineEvents({
        sessionUpdate: "plan",
        entries: [{ content: "a", status: "pending", priority: "high" }],
      }),
    ).toEqual([{ type: "plan", entries: [{ content: "a", status: "pending" }] }]);
    expect(
      engineEvents({
        sessionUpdate: "plan_update",
        plan: { type: "markdown", planId: "p", content: "# Plan" },
      }),
    ).toEqual([{ type: "plan", entries: [{ content: "# Plan", status: "in_progress" }] }]);
    expect(engineEvents({ sessionUpdate: "plan_removed", planId: "p" })).toEqual([
      { type: "plan", entries: [] },
    ]);
    expect(
      engineEvents({
        sessionUpdate: "notice",
        severity: "error",
        title: "Quota",
        description: "spent",
      }),
    ).toEqual([{ type: "notice", level: "error", text: "Quota: spent" }]);
    expect(
      engineEvents({
        sessionUpdate: "config_option_update",
        configOptions: [
          {
            id: "m",
            name: "Model",
            category: "model",
            type: "select",
            currentValue: "a",
            options: [{ group: "g", name: "G", options: [{ value: "a", name: "A" }] }],
          },
        ],
      }),
    ).toEqual([
      {
        type: "choices",
        choices: { models: [{ id: "a", name: "A", description: null }], modes: [] },
      },
    ]);
    expect(engineEvents({ sessionUpdate: "current_mode_update", currentModeId: "x" })).toEqual([]);
  });
});

test("commands and compaction are normalized without turning invalid discovery into success", () => {
  expect(
    engineEvents({
      sessionUpdate: "available_commands_update",
      availableCommands: [{ name: "review", description: "Review changes" }],
    }),
  ).toEqual([{ type: "commands", commands: [{ name: "review", description: "Review changes" }] }]);
  expect(
    engineEvents({
      sessionUpdate: "available_commands_update",
      availableCommands: [{ name: "bad command", description: "Invalid" }],
    }),
  ).toMatchObject([
    { type: "commands", commands: [] },
    { type: "notice", level: "warning" },
  ]);
  expect(
    engineEvents({
      sessionUpdate: "compaction_update",
      compactionId: "one",
      status: "completed",
      summary: [{ type: "text", text: "Kept facts" }],
    }),
  ).toMatchObject([{ type: "compaction", id: "one", status: "completed", summary: "Kept facts" }]);
  expect(
    engineEvents({
      sessionUpdate: "compaction_update",
      compactionId: "one",
      status: "failed",
      summary: null,
      error: "No summary",
    }),
  ).toMatchObject([{ type: "compaction", summary: "", error: "No summary" }]);
  expect(
    engineEvents({
      sessionUpdate: "compaction_summary_chunk",
      compactionId: "one",
      content: { type: "text", text: "More" },
    }),
  ).toEqual([{ type: "compaction", id: "one", append: "More" }]);
});

test("ACP quota capability provides reported windows and reset times without a prompt", async () => {
  const reports: unknown[] = [];
  const { session } = await AcpSession.open({
    launch: { ...fakeEngine().definition.launch, env: { VATAHA_FAKE_QUOTA: "1" } },
    cwd: dataDir,
    mcpServers: [],
    resumeId: null,
    model: null,
    mode: null,
    bunArgs: () => BUN_ARGS,
    handlers: {
      onEvent: (event) => {
        if (event.type === "quota") reports.push(event.quota);
      },
      onPermission: async () => null,
      onExit: () => {},
    },
  });
  try {
    expect(reports).toHaveLength(1);
    expect(reports[0]).toMatchObject({
      pools: [
        {
          poolId: "fixture",
          meters: [{ usedPercent: 25, window: "PT5H", resetsAt: "2030-01-01T12:00:00Z" }],
        },
      ],
    });
  } finally {
    await session.close();
  }
});
