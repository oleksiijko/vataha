/**
 * A small ACP agent for tests, run as `bun src/core/engines/fake/agent.ts`. Each line of the
 * prompt that starts with a marker does one thing, in order; other lines are ignored. A
 * prompt with no marker gets the reply "ok".
 *
 *   reply: <text>        streams <text> as an agent message, in a few chunks
 *   think: <text>        streams <text> as a thought
 *   tool: <title>        a tool call: pending → in_progress → completed, with text output
 *   tool-fail: <title>   a tool call that ends failed
 *   plan: <a>; <b>       a plan; "[x] a" is completed, "[~] a" in progress, otherwise pending
 *   notice: <text>       a warning notice
 *   permission: <title>  an edit tool call (input {command: ["edit", <title>]}, location
 *                        <cwd>/fake.txt) that asks permission, then replies
 *                        "permission: <optionId>" or "permission: cancelled"; the tool call
 *                        ends completed when allowed and failed otherwise
 *   permission-run: <line>  the same for an execute tool call with input {command: <line>}
 *                        and no location (permission rules match its command)
 *   permission-search: <path>  the same for a search tool call with input {pattern, path}
 *                        and no location, as Grep arrives ("" leaves the path out)
 *   echo-env: <NAME>     replies "env:<NAME>=<value>", or "env:<NAME> unset"
 *   echo-args            replies with the agent's command-line arguments as JSON
 *   mcp-permission: <server> <tool>
 *                        asks permission for an MCP tool the way Claude Code (claude-agent-acp
 *                        0.117.0) does: titled "<server>: <tool>", named
 *                        mcp__<server>__<tool> in _meta.claudeCode.toolName; then replies
 *                        "permission: <optionId>" (kept with its own tools off)
 *   delay: <ms>          waits; a cancel ends the turn here with stop reason "cancelled"
 *   usage: <in> <out>    reports this token usage for the turn
 *   stop: <reason>       ends the turn with this stop reason (max_tokens, refusal, …)
 *   fail: <message>      fails the prompt with this error message
 *   git-script: <path>   reads a validated JSON git script on this and subsequent turns;
 *                        commits the named files, or merges and resolves a real conflict
 *   crash                exits the process in the middle of the turn
 *   echo-prompt          replies with every text block of the prompt, joined by " | "
 *   echo-session         replies with the session's cwd, MCP servers, model and mode as JSON
 *   echo-pid             replies with the agent's process id
 *   mcp:<tool> <json>    calls <tool> with <json> arguments on the session's first MCP
 *                        server, shows it as a tool call and replies "mcp:<tool> -> <result>"
 *                        ("mcp:<tool> error -> <message>" when the call fails)
 *   mcp-timeout: <ms>    later mcp: calls give up after <ms>, as an engine's MCP client does
 *                        (the client's own default is 60 s)
 *
 * `--version` prints a version and exits (engine detection). It offers the models
 * fake-small and fake-large and the modes default and plan. Environment:
 * VATAHA_FAKE_NO_HTTP_MCP=1 declares no HTTP MCP support (so the core uses the stdio shim);
 * VATAHA_FAKE_NO_LOAD=1 declares no session loading. Loading replays one history message.
 * VATAHA_FAKE_PROMPT_LOG records received text blocks for process-crash tests.
 * Only protocol messages go to stdout; diagnostics go to stderr.
 */
import { appendFileSync } from "node:fs";
import { basename, join } from "node:path";
import * as acp from "@agentclientprotocol/sdk/unstable";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import {
  getDefaultEnvironment,
  StdioClientTransport,
} from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { revisionSchema } from "@shared/revision";
import { z } from "zod";
import { exitWithParent } from "../../platform/process";
import { runGitScript } from "./git-script";

exitWithParent();

const VERSION = "vataha-fake-engine 1.0.0";
const MODELS = ["fake-small", "fake-large"];
const MODES = ["default", "plan"];
const STOP_REASONS: readonly acp.StopReason[] = [
  "end_turn",
  "max_tokens",
  "max_turn_requests",
  "refusal",
  "cancelled",
];

interface FakeSession {
  cwd: string;
  mcpServers: acp.McpServer[];
  /** Opened with `_meta.fakeEngine.toolsOff`: the built-in tool markers are refused. */
  toolsOff: boolean;
  model: string;
  mode: string;
  abort: AbortController | null;
  gitScript: string | null;
}

const sessions = new Map<string, FakeSession>();

/** Markers that call one of the engine's own tools, refused when its tools are off. */
const BUILTIN_TOOL_MARKERS = new Set<string | undefined>([
  "tool",
  "tool-fail",
  "permission",
  "permission-run",
  "permission-search",
  "plan-review",
  "plan-review-update",
  "subagent",
  "git-script",
]);

/** What the registry's `toolsOff` for this engine sends. */
const toolsOffIn = (meta: unknown) =>
  typeof meta === "object" &&
  meta !== null &&
  "fakeEngine" in meta &&
  JSON.stringify(meta.fakeEngine) === JSON.stringify({ toolsOff: true });
let counter = 0;
const nextId = (prefix: string) => `${prefix}-${++counter}`;

function configOptions(s: FakeSession): acp.SessionConfigOption[] {
  const select = (id: string, category: string, current: string, values: string[]) =>
    ({
      id,
      name: id,
      category,
      type: "select",
      currentValue: current,
      options: values.map((value) => ({ value, name: value })),
    }) satisfies acp.SessionConfigOption;
  return [select("model", "model", s.model, MODELS), select("mode", "mode", s.mode, MODES)];
}

function requireSession(sessionId: string): FakeSession {
  const session = sessions.get(sessionId);
  if (!session) throw acp.RequestError.invalidParams(undefined, `Unknown session ${sessionId}`);
  return session;
}

class Cancelled extends Error {}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(new Cancelled());
    const timer = setTimeout(resolve, ms);
    signal.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        reject(new Cancelled());
      },
      { once: true },
    );
  });
}

function chunks(text: string): string[] {
  const size = Math.max(1, Math.ceil(text.length / 3));
  const parts: string[] = [];
  for (let i = 0; i < text.length; i += size) parts.push(text.slice(i, i + size));
  return parts;
}

function planEntries(spec: string): acp.PlanEntry[] {
  return spec
    .split(";")
    .map((e) => e.trim())
    .filter((e) => e !== "")
    .map((entry) => {
      const status = entry.startsWith("[x]")
        ? "completed"
        : entry.startsWith("[~]")
          ? "in_progress"
          : "pending";
      return { content: entry.replace(/^\[[x~]\]\s*/, ""), status, priority: "medium" };
    });
}

async function callMcpTool(
  server: acp.McpServer | undefined,
  tool: string,
  args: unknown,
  timeoutMs: number | null,
): Promise<string> {
  if (!server) throw new Error("the session has no MCP server");
  if (typeof args !== "object" || args === null || Array.isArray(args)) {
    throw new Error("the arguments must be a JSON object");
  }
  // Scripted room actions follow the same read-then-write contract as an engine.
  if ((tool === "room_post" || tool === "room_read") && !("expectedRevision" in args)) {
    const current: unknown = JSON.parse(await callMcpTool(server, "room_members", {}, timeoutMs));
    if (typeof current !== "object" || current === null || !("revision" in current))
      throw new Error("room_members did not report a revision");
    args = { ...args, expectedRevision: revisionSchema.parse(current.revision) };
  }
  const transport =
    "type" in server && server.type === "http"
      ? new StreamableHTTPClientTransport(new URL(server.url), {
          requestInit: {
            headers: Object.fromEntries(server.headers.map((h) => [h.name, h.value])),
          },
        })
      : "command" in server
        ? new StdioClientTransport({
            command: server.command,
            args: server.args,
            env: {
              ...getDefaultEnvironment(),
              ...Object.fromEntries(server.env.map((e) => [e.name, e.value])),
            },
            stderr: "inherit",
          })
        : null;
  if (!transport)
    throw new Error(`MCP server "${server.name}" uses a transport the fake engine does not speak`);
  const client = new Client({ name: "vataha-fake-engine", version: "1.0.0" });
  try {
    await client.connect(transport);
    const result = await client.callTool(
      { name: tool, arguments: args as Record<string, unknown> },
      undefined,
      timeoutMs === null ? undefined : { timeout: timeoutMs },
    );
    const content = Array.isArray(result.content) ? result.content : [];
    const text = content
      .map((c: unknown) =>
        typeof c === "object" && c !== null && "type" in c && c.type === "text" && "text" in c
          ? String(c.text)
          : "",
      )
      .join("");
    if (result.isError) throw new Error(text || "the tool reported an error");
    return text;
  } finally {
    await client.close();
  }
}

/** Natural-language scripts for setup UI tests; only this fake invents a plan. */
function setupPlan(line: string): unknown | null {
  if (line.startsWith("Plan rooms: ")) {
    const names = line
      .slice("Plan rooms: ".length)
      .split(";")
      .map((name) => name.trim());
    return {
      summary: "Make room for the crew",
      items: names.map((name, i) => ({ op: "create_room", ref: `room${i}`, name, tasks: [] })),
    };
  }
  const isolated = line.startsWith("Set up an isolated crew in ");
  const prefix = isolated ? "Set up an isolated crew in " : "Set up a crew in ";
  if (!line.startsWith(prefix)) return null;
  const path = line.slice(prefix.length).trim();
  const suffix = basename(path).slice(-6);
  return {
    summary: "A project, a builder, and a first task",
    items: [
      { op: "add_project", ref: "project", name: `Atlas ${suffix}`, path },
      {
        op: "create_agent",
        ref: "builder",
        name: `Builder ${suffix}`,
        engineId: "fake",
        autonomy: "ask",
      },
      {
        op: "create_task",
        ref: "task",
        title: `Review the setup ${suffix}`,
        project: "project",
        agent: "builder",
        prompt:
          "Review the project setup and suggest one small improvement. Verify it with the project's checks.",
        start: false,
        ...(isolated && { isolation: "worktree" }),
      },
      { op: "create_room", ref: "room", name: `Build room ${suffix}`, tasks: ["task"] },
      {
        op: "create_flow",
        ref: "flow",
        name: `Build and review ${suffix}`,
        template: "plan-build-review",
        roles: { planner: "builder", builder: "builder", reviewer: "builder" },
      },
    ],
  };
}

async function runPrompt(
  sessionId: string,
  session: FakeSession,
  prompt: acp.ContentBlock[],
  client: acp.AgentContext,
  signal: AbortSignal,
): Promise<acp.PromptResponse> {
  const update = (u: acp.SessionUpdate) =>
    client.notify("session/update", { sessionId, update: u });
  const stream = async (
    kind: "agent_message_chunk" | "agent_thought_chunk",
    text: string,
    pause = 0,
    gate?: string,
  ) => {
    const messageId = nextId("msg");
    for (const [index, part] of chunks(text).entries()) {
      await update({ sessionUpdate: kind, messageId, content: { type: "text", text: part } });
      if (gate && index === 0) {
        const deadline = Date.now() + 20_000;
        while (!(await Bun.file(gate).exists())) {
          if (Date.now() > deadline)
            throw new Error("The browser did not release the setup stream");
          await sleep(20, signal);
        }
      }
      if (pause) await sleep(pause, signal);
    }
  };
  const tool = async (
    title: string,
    outcome: "completed" | "failed",
    output: string,
    kind: acp.ToolKind = "other",
  ) => {
    const toolCallId = nextId("tool");
    await update({
      sessionUpdate: "tool_call",
      toolCallId,
      title,
      kind,
      status: "pending",
      rawInput: { title },
    });
    await update({ sessionUpdate: "tool_call_update", toolCallId, status: "in_progress" });
    await update({
      sessionUpdate: "tool_call_update",
      toolCallId,
      status: outcome,
      content: [{ type: "content", content: { type: "text", text: output } }],
      locations: [{ path: join(session.cwd, "fake.txt"), line: 1 }],
    });
  };

  const texts = prompt.flatMap((b) => (b.type === "text" ? [b.text] : []));
  const lines = texts
    .flatMap((t) => t.split("\n"))
    .flatMap((line) =>
      line.trim() === "Check the setup status"
        ? ["notice: Your plan is safe to review.", "reply: Nothing has been created yet."]
        : [line.trim()],
    );
  let usage: acp.Usage | null = null;
  let stopReason: acp.StopReason = "end_turn";
  let acted = false;
  let mcpTimeoutMs: number | null = null;

  try {
    for (const line of lines) {
      const marker = /^([a-z-]+):\s*(.*)$/.exec(line);
      const plan = setupPlan(line);
      const mcp = plan
        ? [line, "propose_setup", JSON.stringify(plan)]
        : /^mcp:(\S+)\s*(.*)$/.exec(line);
      if (signal.aborted) throw new Cancelled();
      if (line === "Walk me through the setup") {
        acted = true;
        await stream(
          "agent_message_chunk",
          "First, choose a project. Then give an agent a small task with a clear check. Review the plan before creating anything.",
          0,
          process.env.VATAHA_FAKE_HOME_GATE,
        );
        continue;
      }
      if (line === "Show the setup history") {
        acted = true;
        for (let n = 1; n <= 60; n++) {
          await stream(
            "agent_message_chunk",
            `Step ${n}: Keep each task small and check its result before moving on.`,
          );
          await tool(`Reviewed step ${n}`, "completed", "The step is ready.");
        }
        continue;
      }
      if (mcp) {
        acted = true;
        if (plan)
          await stream(
            "agent_message_chunk",
            "Here is a plan for your crew. Choose the items you want to create.",
          );
        const [, name = "", json = ""] = mcp;
        const toolCallId = nextId("tool");
        await update({
          sessionUpdate: "tool_call",
          toolCallId,
          title: plan ? "Prepared a setup plan" : `mcp: ${name}`,
          kind: "other",
          status: "in_progress",
        });
        let reply: string;
        let status: acp.ToolCallStatus = "completed";
        try {
          reply = `mcp:${name} -> ${await callMcpTool(session.mcpServers[0], name, json ? JSON.parse(json) : {}, mcpTimeoutMs)}`;
        } catch (error) {
          status = "failed";
          reply = `mcp:${name} error -> ${error instanceof Error ? error.message : String(error)}`;
        }
        await update({
          sessionUpdate: "tool_call_update",
          toolCallId,
          status,
          content: [{ type: "content", content: { type: "text", text: reply } }],
        });
        await stream(
          "agent_message_chunk",
          plan && status === "completed"
            ? "The plan was answered. Its results are on the card above."
            : reply,
        );
        continue;
      }
      if (line === "crash") {
        console.error("fake engine: crashing on request");
        process.exit(3);
      }
      if (line === "echo-prompt") {
        acted = true;
        await stream("agent_message_chunk", texts.join(" | "));
        continue;
      }
      if (line === "echo-args") {
        acted = true;
        await stream("agent_message_chunk", JSON.stringify(process.argv.slice(2)));
        continue;
      }
      if (line.startsWith("echo-env:")) {
        acted = true;
        const key = line.slice("echo-env:".length).trim();
        const value = process.env[key];
        await stream(
          "agent_message_chunk",
          value === undefined ? `env:${key} unset` : `env:${key}=${value}`,
        );
        continue;
      }
      if (line === "echo-pid") {
        acted = true;
        await stream("agent_message_chunk", String(process.pid));
        continue;
      }
      if (line === "echo-session") {
        acted = true;
        const servers = session.mcpServers.map((s) =>
          "command" in s
            ? {
                name: s.name,
                type: "stdio",
                command: s.command,
                args: s.args,
                env: s.env.map((e) => e.name),
              }
            : s.type === "acp"
              ? { name: s.name, type: s.type }
              : { name: s.name, type: s.type, url: s.url, headers: s.headers.map((h) => h.name) },
        );
        const info = {
          cwd: session.cwd,
          toolsOff: session.toolsOff,
          mcpServers: servers,
          model: session.model,
          mode: session.mode,
        };
        await stream("agent_message_chunk", JSON.stringify(info));
        continue;
      }
      if (!marker) continue;
      const [, name, arg = ""] = marker;
      acted = true;
      if (session.toolsOff && BUILTIN_TOOL_MARKERS.has(name)) {
        // Like an engine whose own tools are off: there is no tool to call.
        await stream("agent_message_chunk", `no tool: ${arg}`);
        continue;
      }
      switch (name) {
        case "git-script":
          session.gitScript = arg;
          break;
        case "commands":
          await update({
            sessionUpdate: "available_commands_update",
            availableCommands: arg
              .split(";")
              .map((name) => ({ name: name.trim(), description: `Run ${name.trim()}` })),
          });
          break;
        case "compact":
          await update({
            sessionUpdate: "compaction_summary_chunk",
            compactionId: "fixture-compaction",
            content: { type: "text", text: arg },
          });
          await update({
            sessionUpdate: "compaction_update",
            compactionId: "fixture-compaction",
            status: "completed",
          });
          break;
        case "images":
          await stream(
            "agent_message_chunk",
            `images: ${prompt.filter((block) => block.type === "image").length}`,
          );
          break;
        case "reply":
          await stream("agent_message_chunk", arg);
          break;
        case "think":
          await stream("agent_thought_chunk", arg);
          break;
        case "mcp-timeout":
          mcpTimeoutMs = Number(arg);
          break;
        case "tool":
          await tool(arg, "completed", `done: ${arg}`, "read");
          break;
        case "tool-fail":
          await tool(arg, "failed", `failed: ${arg}`, "execute");
          break;
        case "subagent": {
          const childId = nextId("native");
          await update({
            sessionUpdate: "subagent_update",
            sessionId: childId,
            title: "Researcher",
            state: { state: "running" },
          });
          await client.notify("session/update", {
            sessionId: childId,
            update: {
              sessionUpdate: "available_commands_update",
              availableCommands: [{ name: "child-only", description: "Child command" }],
            },
          });
          await client.notify("session/update", {
            sessionId: childId,
            update: {
              sessionUpdate: "compaction_summary_chunk",
              compactionId: "fixture-compaction",
              content: { type: "text", text: "Child summary" },
            },
          });
          await client.notify("session/update", {
            sessionId: childId,
            update: {
              sessionUpdate: "compaction_update",
              compactionId: "fixture-compaction",
              status: "completed",
            },
          });
          await client.notify("session/update", {
            sessionId: childId,
            update: {
              sessionUpdate: "user_message_chunk",
              content: { type: "text", text: "Inspect the repository" },
            },
          });
          await client.notify("session/update", {
            sessionId: childId,
            update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: arg } },
          });
          await client.notify("session/update", {
            sessionId: childId,
            update: {
              sessionUpdate: "session_message",
              messageId: "delegation",
              content: [{ type: "text", text: "Report to parent" }],
            },
          });
          await update({
            sessionUpdate: "subagent_update",
            sessionId: childId,
            state: { state: "idle", stopReason: "end_turn" },
          });
          break;
        }
        case "plan-review":
        case "plan-review-update": {
          const toolCallId = nextId("plan");
          const toolCall: acp.ToolCall = {
            toolCallId,
            title: "Approve Plan",
            rawInput: { plan: arg },
            _meta: { claudeCode: { toolName: "ExitPlanMode" } },
          };
          await update({
            sessionUpdate: "tool_call",
            ...toolCall,
            title: "Approve Plan",
            kind: "switch_mode",
            status: "pending",
          });
          const answer = client.request("session/request_permission", {
            sessionId,
            toolCall,
            options: [
              { optionId: "approve", name: "Approve", kind: "allow_once" },
              { optionId: "reject", name: "Reject", kind: "reject_once" },
            ],
          });
          if (name === "plan-review-update") {
            await update({
              sessionUpdate: "tool_call_update",
              toolCallId,
              rawInput: { plan: `${arg} (revised)` },
            });
          }
          const result = await answer;
          await stream(
            "agent_message_chunk",
            result.outcome.outcome === "selected" ? result.outcome.optionId : "cancelled",
          );
          break;
        }
        case "plan":
          await update({ sessionUpdate: "plan", entries: planEntries(arg) });
          break;
        case "notice":
          await update({ sessionUpdate: "notice", severity: "warning", title: arg });
          break;
        case "mcp-permission": {
          const [server = "", toolName = ""] = arg.split(/\s+/);
          const toolCallId = nextId("tool");
          const title = `${server}: ${toolName}`;
          await update({ sessionUpdate: "tool_call", toolCallId, title, kind: "other" });
          const answer = await client.request("session/request_permission", {
            sessionId,
            toolCall: {
              toolCallId,
              title,
              _meta: { claudeCode: { toolName: `mcp__${server}__${toolName}` } },
            },
            options: [
              { optionId: "allow-once", name: "Allow once", kind: "allow_once" },
              { optionId: "reject", name: "Reject", kind: "reject_once" },
            ],
          });
          const chosen =
            answer.outcome.outcome === "selected" ? answer.outcome.optionId : "cancelled";
          await update({
            sessionUpdate: "tool_call_update",
            toolCallId,
            status: chosen.startsWith("allow") ? "completed" : "failed",
          });
          if (signal.aborted) throw new Cancelled();
          await stream("agent_message_chunk", `permission: ${chosen}`);
          break;
        }
        case "permission":
        case "permission-run":
        case "permission-search": {
          const toolCallId = nextId("tool");
          const run = name === "permission-run";
          const search = name === "permission-search";
          await update({
            sessionUpdate: "tool_call",
            toolCallId,
            title: search ? `grep TODO ${arg}` : arg,
            kind: run ? "execute" : search ? "search" : "edit",
            status: "pending",
            rawInput: search
              ? { pattern: "TODO", ...(arg ? { path: arg } : {}) }
              : { command: run ? arg : ["edit", arg] },
            locations: run || search ? [] : [{ path: join(session.cwd, "fake.txt") }],
          });
          const answer = await client.request("session/request_permission", {
            sessionId,
            toolCall: { toolCallId, title: arg },
            options: [
              { optionId: "allow-once", name: "Allow once", kind: "allow_once" },
              { optionId: "allow-always", name: "Always allow", kind: "allow_always" },
              { optionId: "reject", name: "Reject", kind: "reject_once" },
            ],
          });
          const chosen =
            answer.outcome.outcome === "selected" ? answer.outcome.optionId : "cancelled";
          const allowed = chosen.startsWith("allow");
          await update({
            sessionUpdate: "tool_call_update",
            toolCallId,
            status: allowed ? "completed" : "failed",
          });
          if (signal.aborted) throw new Cancelled();
          await stream("agent_message_chunk", `permission: ${chosen}`);
          break;
        }
        case "delay":
          await sleep(Number(arg) || 0, signal);
          break;
        case "usage": {
          const [input = 0, output = 0] = arg.split(/\s+/).map(Number);
          usage = { inputTokens: input, outputTokens: output, totalTokens: input + output };
          break;
        }
        case "stop": {
          const reason = STOP_REASONS.find((r) => r === arg);
          if (!reason)
            throw acp.RequestError.invalidParams(undefined, `Unknown stop reason ${arg}`);
          stopReason = reason;
          break;
        }
        case "fail":
          throw acp.RequestError.internalError(undefined, arg || "fake failure");
        default:
          acted = false;
      }
    }
    if (session.gitScript && !session.toolsOff) {
      acted = true;
      await stream(
        "agent_message_chunk",
        await runGitScript(session.cwd, session.gitScript, signal),
      );
    }
    if (!acted) await stream("agent_message_chunk", "ok");
  } catch (error) {
    if (error instanceof Cancelled) return { stopReason: "cancelled", usage };
    throw error;
  }
  return { stopReason: signal.aborted ? "cancelled" : stopReason, usage };
}

function main(): void {
  if (process.argv.includes("--version")) {
    console.log(VERSION);
    return;
  }
  const writable = new WritableStream<Uint8Array>({
    async write(chunk) {
      await Bun.write(Bun.stdout, chunk);
    },
  });
  const app = acp
    .agent({ name: "vataha-fake-engine" })
    .onRequest("initialize", () => ({
      protocolVersion: acp.PROTOCOL_VERSION,
      agentCapabilities: {
        loadSession: process.env.VATAHA_FAKE_NO_LOAD !== "1",
        mcpCapabilities: { http: process.env.VATAHA_FAKE_NO_HTTP_MCP !== "1" },
        promptCapabilities: { image: true },
        ...(process.env.VATAHA_FAKE_QUOTA === "1" ? { quota: {} } : {}),
      },
      agentInfo: { name: "vataha-fake-engine", version: "1.0.0" },
    }))
    .onRequest("quota/status", () => ({
      pools: [
        {
          poolId: "fixture",
          label: "Test allowance",
          meters: [
            {
              meterId: "window",
              label: "5-hour limit",
              usedPercent: 25,
              window: "PT5H",
              resetsAt: "2030-01-01T12:00:00Z",
            },
          ],
        },
      ],
    }))
    .onRequest("session/new", ({ params }) => {
      const sessionId = `fake-${crypto.randomUUID()}`;
      const session: FakeSession = {
        cwd: params.cwd,
        mcpServers: params.mcpServers,
        toolsOff: toolsOffIn(params._meta),
        model: MODELS[0] ?? "",
        mode: MODES[0] ?? "",
        abort: null,
        gitScript: null,
      };
      sessions.set(sessionId, session);
      return { sessionId, configOptions: configOptions(session) };
    })
    .onRequest("session/load", async ({ params, client }) => {
      if (process.env.VATAHA_FAKE_NO_LOAD === "1")
        throw acp.RequestError.methodNotFound("session/load");
      const session: FakeSession = {
        cwd: params.cwd,
        mcpServers: params.mcpServers,
        toolsOff: toolsOffIn(params._meta),
        model: MODELS[0] ?? "",
        mode: MODES[0] ?? "",
        abort: null,
        gitScript: null,
      };
      sessions.set(params.sessionId, session);
      const replay = (sessionUpdate: "user_message_chunk" | "agent_message_chunk", text: string) =>
        client.notify("session/update", {
          sessionId: params.sessionId,
          update: { sessionUpdate, content: { type: "text", text } },
        });
      await replay("user_message_chunk", "(earlier prompt)");
      await replay("agent_message_chunk", "(earlier reply)");
      return { configOptions: configOptions(session) };
    })
    .onRequest("session/set_config_option", ({ params }) => {
      const session = requireSession(params.sessionId);
      if (!("value" in params) || typeof params.value !== "string") {
        throw acp.RequestError.invalidParams(undefined, "Expected a select value");
      }
      if (params.configId === "model" && MODELS.includes(params.value))
        session.model = params.value;
      else if (params.configId === "mode" && MODES.includes(params.value))
        session.mode = params.value;
      else
        throw acp.RequestError.invalidParams(
          undefined,
          `Unknown ${params.configId} ${params.value}`,
        );
      return { configOptions: configOptions(session) };
    })
    .onRequest("session/prompt", async ({ params, client }) => {
      const receipt = z.string().min(1).optional().parse(process.env.VATAHA_FAKE_PROMPT_LOG);
      if (receipt)
        appendFileSync(
          receipt,
          `${JSON.stringify(params.prompt.flatMap((block) => (block.type === "text" ? [block.text] : [])))}\n`,
        );
      const session = requireSession(params.sessionId);
      if (session.abort)
        throw acp.RequestError.invalidRequest(undefined, "A prompt is already running");
      const abort = new AbortController();
      session.abort = abort;
      try {
        return await runPrompt(params.sessionId, session, params.prompt, client, abort.signal);
      } finally {
        session.abort = null;
      }
    })
    .onNotification("session/cancel", ({ params }) => {
      sessions.get(params.sessionId)?.abort?.abort();
    });
  const connection = app.connect(acp.ndJsonStream(writable, Bun.stdin.stream()));
  connection.closed.then(
    () => process.exit(0),
    (error: unknown) => {
      console.error("fake engine: connection failed:", error);
      process.exit(1);
    },
  );
}

main();
