#!/usr/bin/env bun
/**
 * Opt-in smoke test of the real built-in engines:
 * `bun scripts/smoke-engines.ts [--driver exec] [--engine <id>]`, where `--engine` tests one only.
 * For each installed engine it opens a session in a new temp folder, sends one prompt asking
 * for the single word OK, and reports pass or fail with the engine's error text. It sends
 * exactly one prompt per engine and never retries. Not part of `bun run check`.
 *
 * `--driver exec` runs the command-line driver of every engine that has one instead. Where the
 * driver can take Vataha's MCP server, the same single prompt also asks the engine to call an
 * `echo` tool on a local MCP server, and the report says whether the call arrived.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { randomHex } from "@shared/ids";
import { z } from "zod";
import { AcpSession } from "../src/core/engines/acp-session";
import { EXEC_CATALOGS, execReadiness, mergeModels } from "../src/core/engines/catalog";
import { claudeCodeLaunch } from "../src/core/engines/claude-code";
import { detectEngine, messageOf } from "../src/core/engines/detect";
import type { EngineSession } from "../src/core/engines/engine-session";
import { EXEC_ADAPTERS } from "../src/core/engines/exec/adapters";
import { ExecSession } from "../src/core/engines/exec/exec-session";
import { builtinEngines } from "../src/core/engines/registry";

const PROMPT = "Reply with the single word OK and nothing else. Do not use any tools.";
const TURN_TIMEOUT_MS = 180_000;

interface Result {
  engine: string;
  outcome: "pass" | "fail" | "not installed";
  detail: string;
}

type Entry = ReturnType<typeof builtinEngines>[number];

async function withTimeout<T>(work: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error(`no answer within ${TURN_TIMEOUT_MS / 1000} s`)),
      TURN_TIMEOUT_MS,
    );
  });
  return Promise.race([work, timeout]).finally(() => clearTimeout(timer));
}

/** A local MCP server with one `echo` tool; counts the calls that reach it. */
function echoServer() {
  const key = randomHex(16);
  const calls: string[] = [];
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(req) {
      if (req.headers.get("authorization") !== `Bearer ${key}`) {
        return new Response("unauthorized", { status: 401 });
      }
      const mcp = new McpServer({ name: "vataha", version: "1.0.0" });
      mcp.registerTool(
        "echo",
        { description: "Echoes the text back.", inputSchema: { text: z.string() } },
        ({ text }) => {
          calls.push(text);
          return { content: [{ type: "text", text: `echo ${text}` }] };
        },
      );
      const transport = new WebStandardStreamableHTTPServerTransport({
        sessionIdGenerator: undefined,
        enableJsonResponse: true,
      });
      await mcp.connect(transport);
      return transport.handleRequest(req);
    },
  });
  return {
    calls,
    spec: {
      name: "vataha",
      transport: "http" as const,
      url: `http://127.0.0.1:${server.port}/mcp`,
      headers: { Authorization: `Bearer ${key}` },
    },
    stop: () => server.stop(true),
  };
}

const MCP_PROMPT =
  "Call the `echo` tool of the `vataha` MCP server once with the text OK. Then reply with the single word OK and nothing else. Use no other tools.";

async function smokeExec(entry: Entry): Promise<Result | null> {
  const { definition } = entry;
  const exec = definition.exec;
  if (!exec) return null;
  const status = await detectEngine({ ...definition, launch: exec }, entry.versionArgs);
  if (!status.installed) {
    return { engine: definition.id, outcome: "not installed", detail: status.problem ?? "" };
  }
  const ready = await execReadiness(definition, status);
  const models = mergeModels(EXEC_CATALOGS[exec.adapter].models, ready.discovered);
  const mcp = EXEC_ADAPTERS[exec.adapter].prepareMcp ? echoServer() : null;
  const cwd = mkdtempSync(join(tmpdir(), `vataha-smoke-exec-${definition.id}-`));
  let reply = "";
  let session: EngineSession | null = null;
  const started = Date.now();
  const facts = [
    status.version ?? "?",
    `signed in: ${ready.status.loggedIn ?? "unknown"}`,
    `models: ${ready.discovered.length > 0 ? `${ready.discovered.length} discovered` : "curated"}`,
  ];
  try {
    const opened = await ExecSession.open({
      label: definition.label,
      launch: exec,
      version: status.version,
      models,
      cwd,
      mcpServers: mcp ? [mcp.spec] : [],
      resumeId: null,
      model: null,
      mode: null,
      autonomy: "free",
      handlers: {
        onEvent: (event) => {
          if (event.type === "text" && event.kind === "agent_message") reply += event.text;
        },
        onPermission: async () => null,
        onExit: () => {},
        onSessionId: (id) => facts.push(`session ${id.slice(0, 12)}…`),
      },
    });
    session = opened.session;
    facts.push(...opened.notices.map((n) => `notice: ${n}`));
    const result = await withTimeout(opened.session.prompt([mcp ? MCP_PROMPT : PROMPT]));
    const seconds = ((Date.now() - started) / 1000).toFixed(1);
    const said = reply.trim();
    const ok = result.stopReason === "end_turn" && /\bok\b/i.test(said);
    if (mcp) facts.push(`mcp tool called: ${mcp.calls.length > 0 ? "yes" : "no"}`);
    return {
      engine: definition.id,
      outcome: ok ? "pass" : "fail",
      detail: `${facts.join("; ")}; stop ${result.stopReason}; replied ${JSON.stringify(said.slice(0, 80))} in ${seconds} s`,
    };
  } catch (error) {
    if (mcp) facts.push(`mcp tool called: ${mcp.calls.length > 0 ? "yes" : "no"}`);
    return {
      engine: definition.id,
      outcome: "fail",
      detail: `${facts.join("; ")}; ${messageOf(error)}`,
    };
  } finally {
    await session?.close();
    mcp?.stop();
    rmSync(cwd, { recursive: true, force: true });
  }
}

async function smoke(entry: Entry): Promise<Result> {
  const { definition } = entry;
  const status = await detectEngine(definition, entry.versionArgs);
  if (!status.installed) {
    return { engine: definition.id, outcome: "not installed", detail: status.problem ?? "" };
  }
  const cwd = mkdtempSync(join(tmpdir(), `vataha-smoke-${definition.id}-`));
  let reply = "";
  let session: AcpSession | null = null;
  const started = Date.now();
  try {
    const opened = await AcpSession.open({
      // The launch line a session gets (the registry applies the same rule).
      launch: claudeCodeLaunch(definition.launch, status.version),
      cwd,
      mcpServers: [],
      resumeId: null,
      model: null,
      mode: null,
      handlers: {
        onEvent: (event) => {
          if (event.type === "text" && event.kind === "agent_message") reply += event.text;
        },
        // The prompt needs no tools; refuse anything the engine asks for.
        onPermission: async () => null,
        onExit: () => {},
      },
    });
    session = opened.session;
    const result = await withTimeout(opened.session.prompt([PROMPT]));
    const seconds = ((Date.now() - started) / 1000).toFixed(1);
    const said = reply.trim();
    const ok = result.stopReason === "end_turn" && /\bok\b/i.test(said);
    return {
      engine: definition.id,
      outcome: ok ? "pass" : "fail",
      detail: `${status.version ?? "?"}; stop ${result.stopReason}; replied ${JSON.stringify(said.slice(0, 80))} in ${seconds} s`,
    };
  } catch (error) {
    return {
      engine: definition.id,
      outcome: "fail",
      detail: `${status.version ?? "?"}; ${messageOf(error)}`,
    };
  } finally {
    await session?.close();
    rmSync(cwd, { recursive: true, force: true });
  }
}

const execDriver = process.argv.includes("--driver") && process.argv.includes("exec");
const only = process.argv.includes("--engine")
  ? process.argv[process.argv.indexOf("--engine") + 1]
  : undefined;
const results: Result[] = [];
for (const entry of builtinEngines({})) {
  if (execDriver && !entry.definition.exec) continue;
  if (only !== undefined && entry.definition.id !== only) continue;
  process.stdout.write(`${entry.definition.id}${execDriver ? " (exec)" : ""}… `);
  const result = execDriver ? await smokeExec(entry) : await smoke(entry);
  if (!result) continue;
  console.log(`${result.outcome}: ${result.detail}`);
  results.push(result);
}
const failed = results.filter((r) => r.outcome === "fail");
console.log(
  `\n${results.filter((r) => r.outcome === "pass").length} passed, ${failed.length} failed, ${results.filter((r) => r.outcome === "not installed").length} not installed`,
);
process.exit(failed.length > 0 ? 1 : 0);
