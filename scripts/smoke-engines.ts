#!/usr/bin/env bun
/**
 * Opt-in smoke test of the real built-in engines:
 * `bun scripts/smoke-engines.ts [--driver exec] [--engine <id>] [--model <id>]`, where `--engine` tests one only.
 * For each installed engine it opens a session in a new temp folder, sends one prompt asking
 * for the single word OK, and reports pass or fail without printing the reply. It sends
 * exactly one prompt per engine and never retries. With --feedback it uses a synthetic
 * PR comment and checks for a random code instead of the word OK. Not part of `bun run check`.
 *
 * `--driver exec` runs the command-line driver of every engine that has one instead. Where the
 * driver can take Vataha's MCP server, and for Claude Code, that prompt asks it to call an
 * `echo` tool on a local MCP server, and the report says whether the call arrived.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { randomHex } from "@shared/ids";
import { pullFeedbackMessage } from "@shared/review";
import { z } from "zod";
import { AcpSession } from "../src/core/engines/acp-session";
import { EXEC_CATALOGS, execReadiness, mergeModels } from "../src/core/engines/catalog";
import { CLAUDE_CODE_ID, claudeCodeLaunch } from "../src/core/engines/claude-code";
import { detectEngine, messageOf } from "../src/core/engines/detect";
import { type EngineSession, failureSummary } from "../src/core/engines/engine-session";
import { EXEC_ADAPTERS } from "../src/core/engines/exec/adapters";
import { ExecSession } from "../src/core/engines/exec/exec-session";
import { builtinEngines } from "../src/core/engines/registry";
import { BUILTIN_SERVER_NAME } from "../src/core/mcp/builtin";
import { bunChildArgs } from "../src/core/platform/bun-child";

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
      () => reject(new Error(`timed out after ${TURN_TIMEOUT_MS / 1000} s`)),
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
      const mcp = new McpServer({ name: BUILTIN_SERVER_NAME, version: "1.0.0" });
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
      name: BUILTIN_SERVER_NAME,
      transport: "http" as const,
      url: `http://127.0.0.1:${server.port}/mcp`,
      headers: { Authorization: `Bearer ${key}` },
    },
    stop: () => server.stop(true),
  };
}

const MCP_ECHO = `Call the echo tool of the ${BUILTIN_SERVER_NAME} MCP server once with the text OK.`;
const MCP_PROMPT = `${MCP_ECHO} Then reply with the single word OK and nothing else. Use no other tools.`;

async function checkReply(
  engine: string,
  session: EngineSession,
  mcp: ReturnType<typeof echoServer> | null,
  reply: string[],
  facts: string[],
  started: number,
): Promise<Result> {
  let expected = "OK";
  let prompt = mcp ? MCP_PROMPT : PROMPT;
  if (values.feedback) {
    expected = randomHex(6);
    const item = {
      id: 1,
      kind: "inline" as const,
      title: "reviewer",
      location: "pages.ts:14",
      body: `Verification code ${expected}`,
    };
    const tools = mcp ? `${MCP_ECHO} Use no other tools.` : "Use no tools.";
    prompt = pullFeedbackMessage(
      { repo: "acme/widgets", number: 7, headSha: "a".repeat(40), entries: [item], warnings: [] },
      [item],
      `${tools} Reply with only the verification code from the selected feedback.`,
    );
    facts.push("synthetic PR feedback");
  }
  const result = await withTimeout(session.prompt([prompt]));
  const exact = reply.join("").trim() === expected;
  const echoed = !mcp || (mcp.calls.length === 1 && mcp.calls[0] === "OK");
  if (mcp) facts.push(`MCP echoes: ${mcp.calls.length}, exact: ${echoed}`);
  const seconds = ((Date.now() - started) / 1000).toFixed(1);
  return {
    engine,
    outcome: result.stopReason === "end_turn" && exact && echoed ? "pass" : "fail",
    detail: `${facts.join("; ")}; stop ${result.stopReason}; exact reply: ${exact} in ${seconds} s`,
  };
}

async function smokeExec(entry: Entry): Promise<Result | null> {
  const { definition } = entry;
  const exec = definition.exec;
  if (!exec) return null;
  const status = await detectEngine({ ...definition, launch: exec }, entry.versionArgs, {
    driver: "exec",
  });
  if (!status.installed) {
    return {
      engine: definition.id,
      outcome: "not installed",
      detail: status.problem ? failureSummary(status.problem) : "",
    };
  }
  const ready = await execReadiness(definition, status);
  const discovered = ready.discovered ?? [];
  const models = mergeModels(EXEC_CATALOGS[exec.adapter].models, discovered);
  if (model && !models.some((entry) => entry.id === model)) {
    return {
      engine: definition.id,
      outcome: "fail",
      detail: "Choose a model listed for this engine.",
    };
  }
  const mcp = EXEC_ADAPTERS[exec.adapter].prepareMcp ? echoServer() : null;
  const cwd = mkdtempSync(join(tmpdir(), `vataha-smoke-exec-${definition.id}-`));
  const reply: string[] = [];
  let session: EngineSession | null = null;
  const started = Date.now();
  const facts = [
    status.version ?? "?",
    `signed in: ${ready.status.loggedIn ?? "unknown"}`,
    `models: ${discovered.length > 0 ? `${discovered.length} discovered` : "curated"}`,
  ];
  try {
    const opened = await ExecSession.open({
      label: definition.label,
      launch: exec,
      version: status.version,
      models,
      cwd,
      mcpServers: mcp ? [mcp.spec] : [],
      bunArgs: () => bunChildArgs(cwd),
      resumeId: null,
      model,
      mode: null,
      autonomy: "ask",
      handlers: {
        onEvent: (event) => {
          if (event.type === "text" && event.kind === "agent_message") reply.push(event.text);
        },
        onPermission: async () => null,
        onExit: (reason) => facts.push(failureSummary(reason)),
        onSessionId: () => facts.push("session started"),
      },
    });
    session = opened.session;
    facts.push(...opened.notices.map((n) => `notice: ${n}`));
    return await checkReply(definition.id, session, mcp, reply, facts, started);
  } catch (error) {
    if (mcp) facts.push(`MCP echoes: ${mcp.calls.length}, exact: ${mcp.calls[0] === "OK"}`);
    return {
      engine: definition.id,
      outcome: "fail",
      detail: `${facts.join("; ")}; ${failureSummary(messageOf(error))}`,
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
    return {
      engine: definition.id,
      outcome: "not installed",
      detail: status.problem ? failureSummary(status.problem) : "",
    };
  }
  const cwd = mkdtempSync(join(tmpdir(), `vataha-smoke-${definition.id}-`));
  const reply: string[] = [];
  const facts = [status.version ?? "?"];
  const mcp = definition.id === CLAUDE_CODE_ID ? echoServer() : null;
  let session: AcpSession | null = null;
  const started = Date.now();
  try {
    const opened = await AcpSession.open({
      // The launch line a session gets (the registry applies the same rule).
      launch: claudeCodeLaunch(definition.launch, status.version),
      cwd,
      mcpServers: mcp ? [mcp.spec] : [],
      ...(mcp && definition.toolsOff ? { meta: definition.toolsOff } : {}),
      bunArgs: () => bunChildArgs(cwd),
      resumeId: null,
      model,
      mode: null,
      handlers: {
        onEvent: (event) => {
          if (event.type === "text" && event.kind === "agent_message") reply.push(event.text);
        },
        onPermission: async ({ toolName, options }) => {
          if (!mcp || toolName !== `mcp__${BUILTIN_SERVER_NAME}__echo`) return null;
          return options.find((option) => option.kind === "allow_once")?.id ?? null;
        },
        onExit: (reason) => facts.push(failureSummary(reason)),
      },
    });
    session = opened.session;
    if (model && opened.effectiveModel !== model) {
      return {
        engine: definition.id,
        outcome: "fail",
        detail: "The engine did not select the requested model. No prompt was sent.",
      };
    }
    facts.push(`model ${opened.effectiveModel ?? "default"}`);
    return await checkReply(definition.id, session, mcp, reply, facts, started);
  } catch (error) {
    return {
      engine: definition.id,
      outcome: "fail",
      detail: `${status.version ?? "?"}; ${failureSummary(messageOf(error))}`,
    };
  } finally {
    await session?.close();
    mcp?.stop();
    rmSync(cwd, { recursive: true, force: true });
  }
}

const { values } = parseArgs({
  options: {
    driver: { type: "string", default: "acp" },
    engine: { type: "string" },
    model: { type: "string" },
    feedback: { type: "boolean" },
  },
});
const execDriver = values.driver === "exec";
if (!execDriver && values.driver !== "acp") throw new Error("Choose --driver acp or exec.");
const only = values.engine;
const model = values.model?.trim() ?? null;
if (values.model !== undefined && (!only || !model)) {
  throw new Error("Choose one --engine and a nonblank --model.");
}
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
if (!results.length) throw new Error("No engine matches this name and driver.");
const failed = results.filter((r) => r.outcome === "fail");
console.log(
  `\n${results.filter((r) => r.outcome === "pass").length} passed, ${failed.length} failed, ${results.filter((r) => r.outcome === "not installed").length} not installed`,
);
process.exit(failed.length || (only !== undefined && results[0]?.outcome !== "pass") ? 1 : 0);
