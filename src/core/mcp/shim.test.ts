// The shim as an engine runs it: a child process speaking line-delimited JSON-RPC on stdio.

import { afterEach, beforeEach, expect, test } from "bun:test";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { createRoomService, type Rooms } from "../rooms/rooms";
import { FakeSessions, FakeTasks, type Kit, openKit, type Served, serve } from "../rooms/test-kit";
import { createMcpToolRegistry, mcpRoutes } from "./server";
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
