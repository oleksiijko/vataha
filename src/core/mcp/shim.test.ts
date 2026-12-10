// The shim as an engine runs it: a child process speaking line-delimited JSON-RPC on stdio.

import { afterEach, beforeEach, expect, test } from "bun:test";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { createRoomService, type Rooms } from "../rooms/rooms";
import { FakeSessions, FakeTasks, type Kit, openKit, type Served, serve } from "../rooms/test-kit";
import { createMcpToolRegistry, mcpRoutes } from "./server";
import { runMcpShim, SHIM_MAX_LINE_BYTES } from "./shim";
import { registerCrewTools } from "./tools-crew";

const CLI = join(import.meta.dir, "../../cli/index.ts");

let kit: Kit;
let tasks: FakeTasks;
let rooms: Rooms;
let served: Served;

beforeEach(() => {
  kit = openKit();
  tasks = new FakeTasks();
  const sessions = new FakeSessions();
  rooms = createRoomService({ db: kit.db, bus: kit.bus, tasks, sessions });
  const registry = createMcpToolRegistry();
  registerCrewTools(registry, { db: kit.db, rooms, tasks, sessions });
  served = serve(kit.bus, mcpRoutes({ db: kit.db, registry }));
});

afterEach(async () => {
  await served.stop();
  rooms.dispose();
  kit.close();
});

/** Runs the shim, feeds it these lines, closes stdin and collects what it printed. */
async function runShim(url: string, lines: string[], waitForLines = 0) {
  const child = Bun.spawn([process.execPath, CLI, "mcp-shim", url], {
    stdin: "pipe",
    stdout: "pipe",
    stderr: "pipe",
  });
  for (const line of lines) child.stdin.write(`${line}\n`);
  await child.stdin.flush();
  const out: string[] = [];
  const reader = child.stdout.getReader();
  let buffered = "";
  const decoder = new TextDecoder();
  // Wait for the answers before closing stdin; requests still in flight are dropped then.
  while (out.length < waitForLines) {
    const { done, value } = await reader.read();
    if (done) break;
    buffered += decoder.decode(value, { stream: true });
    const parts = buffered.split("\n");
    buffered = parts.pop() ?? "";
    out.push(...parts);
  }
  await child.stdin.end();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffered += decoder.decode(value, { stream: true });
  }
  out.push(...buffered.split("\n").filter((l) => l !== ""));
  const code = await child.exited;
  return { code, out, err: await new Response(child.stderr).text() };
}

test("an MCP client reaches the tools through the shim", async () => {
  const solo = kit.task("Solo");
  const client = new Client({ name: "stdio-engine", version: "1.0.0" });
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [CLI, "mcp-shim", `${served.url}/mcp/${kit.sessionOf(solo.id).key}`],
      stderr: "pipe",
    }),
  );
  try {
    const tools = (await client.listTools()).tools.map((t) => t.name).sort();
    expect(tools).toEqual(["ask_user", "set_status"]);
    const result = (await client.callTool({
      name: "set_status",
      arguments: { text: "Working through the shim" },
    })) as CallToolResult;
    expect(result.content).toEqual([{ type: "text", text: "Status updated." }]);
    expect(tasks.statuses).toEqual([{ taskId: solo.id, text: "Working through the shim" }]);
  } finally {
    await client.close();
  }
});

test("a bad line gets a JSON-RPC error and the shim keeps going", async () => {
  const key = kit.sessionOf(kit.task("Solo").id).key;
  const initialize = {
    jsonrpc: "2.0",
    id: 7,
    method: "initialize",
    params: {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "t", version: "1" },
    },
  };
  const { code, out } = await runShim(
    `${served.url}/mcp/${key}`,
    ["this is not json", '{"jsonrpc":"2.0","id":1}', JSON.stringify(initialize)],
    3,
  );
  expect(code).toBe(0);
  const messages = out.map((line) => JSON.parse(line) as Record<string, unknown>);
  expect(messages).toHaveLength(3);
  expect(messages.slice(0, 2).map((m) => [m.id, (m.error as { code: number }).code])).toEqual([
    [null, -32700],
    [null, -32600],
  ]);
  expect(messages[2]).toMatchObject({ id: 7, result: { serverInfo: { name: "crew" } } });
});

test("an unreachable server is reported per request, never as stray stdout", async () => {
  // A port that was just free: start a server, note its port, stop it.
  const gone = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() });
  const port = gone.port;
  await gone.stop(true);
  const { code, out, err } = await runShim(
    `http://127.0.0.1:${port}/mcp/abc`,
    [JSON.stringify({ jsonrpc: "2.0", id: "x1", method: "tools/list" })],
    1,
  );
  expect(code).toBe(0);
  expect(out).toHaveLength(1);
  const message = JSON.parse(out[0] ?? "{}") as {
    id: string;
    error: { code: number; message: string };
  };
  expect(message.id).toBe("x1");
  expect(message.error.code).toBe(-32603);
  expect(message.error.message).toContain("The MCP server did not answer");
  expect(message.error.message).not.toContain("/mcp/abc");
  expect(err).toContain("mcp-shim:");
});

test("closing stdin ends the shim cleanly; a missing URL is a usage error", async () => {
  expect((await runShim(`${served.url}/mcp/abc`, [])).code).toBe(0);
  const usage = Bun.spawnSync([process.execPath, CLI, "mcp-shim"]);
  expect(usage.exitCode).toBe(2);
  expect(usage.stdout.toString()).toBe("");
  expect(Bun.spawnSync([process.execPath, CLI, "mcp-shim", "file:///x"]).exitCode).toBe(2);
});

// ─── Every request gets an answer ────────────────────────────────────────────────────────

const toolCall = (id: number) =>
  JSON.stringify({
    jsonrpc: "2.0",
    id,
    method: "tools/call",
    params: { name: "ask_user", arguments: { question: "x" } },
  });

/** An SSE answer that sends a keep-alive comment and then ends or breaks without a reply. */
function stubServer(mode: "close" | "error" | "hold") {
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(req) {
      if (req.method !== "POST") return new Response(null, { status: 405 });
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode(": keep-alive\n\n"));
          if (mode === "close") setTimeout(() => controller.close(), 50);
          // Dropping the connection mid-answer, as a core that stops does.
          if (mode === "error") setTimeout(() => server.stop(true), 50);
        },
      });
      return new Response(stream, { headers: { "content-type": "text/event-stream" } });
    },
  });
  return server;
}

/** Runs the shim in process; stdin stays open until `release` resolves. */
async function shimInProcess(url: string, lines: string[], release: Promise<void>) {
  const out: string[] = [];
  async function* input() {
    for (const line of lines) yield new TextEncoder().encode(`${line}\n`);
    await release;
  }
  const done = runMcpShim(new URL(url), {
    input: input(),
    write: (text) => out.push(...text.split("\n").filter((l) => l !== "")),
    log: () => {},
  });
  return { out, done };
}

const errorOf = (line: string | undefined) =>
  JSON.parse(line ?? "{}") as { id: number | null; error?: { code: number; message: string } };

for (const mode of ["close", "error"] as const) {
  test(`an answer stream that ${mode === "close" ? "ends" : "breaks"} without a reply gets an error`, async () => {
    const server = stubServer(mode);
    let release = () => {};
    const { out, done } = await shimInProcess(
      `http://127.0.0.1:${server.port}/mcp/k`,
      [toolCall(7)],
      new Promise<void>((resolve) => {
        release = resolve;
      }),
    );
    try {
      for (let i = 0; i < 100 && out.length === 0; i++) await Bun.sleep(20);
      expect(out).toHaveLength(1);
      expect(errorOf(out[0])).toMatchObject({ id: 7, error: { code: -32603 } });
    } finally {
      release();
      await done;
      await server.stop(true);
    }
    expect(out).toHaveLength(1);
  });
}

test("closing stdin answers every request still in flight", async () => {
  const server = stubServer("hold");
  const { out, done } = await shimInProcess(
    `http://127.0.0.1:${server.port}/mcp/k`,
    [toolCall(1), toolCall(2)],
    Bun.sleep(200),
  );
  await done;
  await server.stop(true);
  expect(out.map((line) => errorOf(line).id).sort()).toEqual([1, 2]);
  expect(errorOf(out[0]).error?.message).toContain("closed");
});

test("a line over the cap is refused and the next line still goes through", async () => {
  const key = kit.sessionOf(kit.task("Solo").id).key;
  const huge = `{"pad":"${"x".repeat(SHIM_MAX_LINE_BYTES)}`;
  const list = JSON.stringify({ jsonrpc: "2.0", id: 3, method: "tools/list" });
  const out: string[] = [];
  async function* input() {
    // Split the long line across chunks, as a pipe would.
    yield new TextEncoder().encode(huge.slice(0, 5_000_000));
    yield new TextEncoder().encode(huge.slice(5_000_000));
    yield new TextEncoder().encode(`\n${list}\n`);
    for (let i = 0; i < 100 && out.length < 2; i++) await Bun.sleep(20);
  }
  await runMcpShim(new URL(`${served.url}/mcp/${key}`), {
    input: input(),
    write: (text) => out.push(...text.split("\n").filter((l) => l !== "")),
    log: () => {},
  });
  expect(errorOf(out[0])).toMatchObject({ id: null, error: { code: -32600 } });
  expect(errorOf(out[0]).error?.message).toContain("bytes");
  expect(JSON.parse(out[1] ?? "{}")).toMatchObject({ id: 3, result: { tools: expect.any(Array) } });
});

test("VATAHA_MCP_HEADERS reaches the server on every request; a bad value is refused", async () => {
  const seen: (string | null)[] = [];
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(req) {
      seen.push(req.headers.get("x-api-key"));
      return Response.json({ jsonrpc: "2.0", id: 5, result: { tools: [] } });
    },
  });
  try {
    const child = Bun.spawn(
      [process.execPath, CLI, "mcp-shim", `http://127.0.0.1:${server.port}/mcp/k`],
      {
        stdin: "pipe",
        stdout: "pipe",
        stderr: "pipe",
        env: { ...process.env, VATAHA_MCP_HEADERS: JSON.stringify({ "X-Api-Key": "s3cret" }) },
      },
    );
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 5, method: "tools/list" })}\n`);
    await child.stdin.flush();
    const reader = child.stdout.getReader();
    const first = await reader.read();
    await child.stdin.end();
    reader.releaseLock();
    expect(await child.exited).toBe(0);
    expect(new TextDecoder().decode(first.value)).toContain('"id":5');
    expect(seen).toEqual(["s3cret"]);
  } finally {
    await server.stop(true);
  }
  const bad = Bun.spawnSync([process.execPath, CLI, "mcp-shim", "http://127.0.0.1:9/mcp/k"], {
    env: { ...process.env, VATAHA_MCP_HEADERS: "[1]" },
  });
  expect(bad.exitCode).toBe(1);
  expect(bad.stdout.toString()).toBe("");
  expect(bad.stderr.toString()).toContain("VATAHA_MCP_HEADERS");
});
