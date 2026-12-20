// Adapted from agetor (MIT). See THIRD_PARTY_NOTICES.md.
/**
 * A stand-in for the Codex, Gemini, Cursor and Antigravity command lines, for tests. Run as
 * `bun src/core/engines/exec/fake-cli.ts …` with `VATAHA_FAKE_CLI` set to the format to speak.
 * It reads the prompt the way the real CLI does (stdin for codex and gemini, the last argument
 * otherwise) and prints one turn of that CLI's JSON lines. Each prompt line that starts with a
 * marker does one thing, in order; a prompt with no marker gets the reply "OK (…)" saying
 * what arrived.
 *
 *   reply: <text>     the answer (Gemini and Antigravity stream it in fragments)
 *   reply-bytes: <n>  an answer of <n> characters: "0123456789" repeated
 *   think: <text>     a thought (Codex only)
 *   tool: <name>      a tool call that succeeds; tool-fail: <name> one that fails
 *   plan: <a>; <b>    a to-do list (Codex only)
 *   delay: <ms>       waits before ending the turn (to test cancel)
 *   fail: <message>   ends the turn with the CLI's failure event
 *   crash             exits 3 with a message on stderr and no terminal event
 *   silent            exits 0 having printed nothing
 *   leave-child: <ms> leaves a helper holding its output for <ms>; replies "left <pid>"
 *   after-done: <text> prints <text> as an answer after its terminal event
 *   refuse: <message> exits 1 before the session starts, the message and a stack on stderr
 *   lost-session      when resuming, exits 1 saying it has no record of the session
 *   echo-session      replies "session <id> resumed=<true|false>"
 *   echo-prompt       replies with the whole prompt it was given
 *   echo-argv         replies with the arguments as JSON
 *   echo-env          replies with the environment of a command it runs, as JSON (Codex drops
 *                     names containing KEY, SECRET or TOKEN from it, as its default policy does)
 *   echo-var: <name>  replies "env:<name>=<value>", or "env:<name> unset", from its own environment
 *   mcp: <tool> <json>  calls the tool on the MCP server handed over the CLI's own way
 *
 * Outside a turn: `--version` prints a version; `login status` exits 0.
 */
import { readFileSync } from "node:fs";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

import { exitWithParent } from "../../platform/process";

exitWithParent();

const format = process.env.VATAHA_FAKE_CLI ?? "codex";
const argv = process.argv.slice(2);

// What the fake prints goes out with Bun.write, and it exits only once that is written:
// `process.stdout.write` keeps what a full pipe did not take, and `process.exit` drops it, so
// the end of a long answer went missing.
let queued = "";
let written: Promise<unknown> = Promise.resolve();

/** Writes what `print` queued, after what went before it; resolves once all of it is written. */
function flushOutput(): Promise<unknown> {
  if (queued !== "") {
    const chunk = queued;
    queued = "";
    written = written.then(() => Bun.write(Bun.stdout, chunk));
  }
  return written;
}

function print(text: string): void {
  if (queued === "") queueMicrotask(() => void flushOutput());
  queued += text;
}

function out(value: object): void {
  print(`${JSON.stringify(value)}\n`);
}

async function exit(code: number): Promise<never> {
  await flushOutput();
  process.exit(code);
}

function flagValue(...names: string[]): string | null {
  for (const name of names) {
    const index = argv.indexOf(name);
    if (index >= 0 && index + 1 < argv.length) return argv[index + 1] ?? null;
  }
  return null;
}

/** The MCP server the real CLI would have been given, from this invocation only. */
function mcpServer(): { url: string; headers: Record<string, string> } | null {
  if (format === "codex") {
    const overrides = argv.filter((_, i) => argv[i - 1] === "-c");
    const url = overrides.find((o) => /^mcp_servers\.[^.]+\.url=/.test(o));
    if (!url) return null;
    const headers: Record<string, string> = {};
    const table = overrides.find((o) => /^mcp_servers\.[^.]+\.env_http_headers=/.test(o)) ?? "";
    for (const [, name, variable] of table.matchAll(/"([^"]+)" = "([^"]+)"/g)) {
      if (name && variable) headers[name] = process.env[variable] ?? "";
    }
    return { url: JSON.parse(url.slice(url.indexOf("=") + 1)), headers };
  }
  if (format === "gemini") {
    const path = process.env.GEMINI_CLI_SYSTEM_SETTINGS_PATH;
    if (!path) return null;
    const settings = JSON.parse(readFileSync(path, "utf8"));
    const server = Object.values(settings.mcpServers ?? {})[0] as
      | { httpUrl: string; headers?: Record<string, string> }
      | undefined;
    if (!server) return null;
    const expand = (v: string) => v.replace(/\$(\w+)/g, (_, name) => process.env[name] ?? "");
    const headers = Object.fromEntries(
      Object.entries(server.headers ?? {}).map(([k, v]) => [k, expand(v)]),
    );
    return { url: server.httpUrl, headers };
  }
  return null;
}

async function callMcpTool(tool: string, args: Record<string, unknown>): Promise<string> {
  const server = mcpServer();
  if (!server) throw new Error("no MCP server was handed over");
  const transport = new StreamableHTTPClientTransport(new URL(server.url), {
    requestInit: { headers: server.headers },
  });
  const client = new Client({ name: "vataha-fake-cli", version: "1.0.0" });
  try {
    await client.connect(transport);
    const result = await client.callTool({ name: tool, arguments: args });
    const content = Array.isArray(result.content) ? result.content : [];
    return content
      .map((c: unknown) =>
        typeof c === "object" && c !== null && "text" in c ? String(c.text) : "",
      )
      .join("");
  } finally {
    await client.close();
  }
}

/** Builders for one CLI's lines. */
interface Dialect {
  start(sessionId: string): void;
  text(text: string): void;
  thought(text: string): void;
  tool(name: string, ok: boolean, n: number): void;
  plan(entries: string[]): void;
  finish(sessionId: string, reply: string): void;
  fail(sessionId: string, message: string): void;
}

const fragments = (text: string) => text.match(/.{1,3}/gs) ?? [];

/** `n` characters of "0123456789" repeated, so a cut or a reordering shows. */
const longText = (n: number) => "0123456789".repeat(Math.ceil(n / 10)).slice(0, n);

const DIALECTS: Record<string, Dialect> = {
  codex: {
    start: (id) => {
      out({ type: "thread.started", thread_id: id });
      out({ type: "turn.started" });
    },
    text: (text) =>
      out({ type: "item.completed", item: { id: "item_msg", type: "agent_message", text } }),
    thought: (text) =>
      out({ type: "item.completed", item: { id: "item_think", type: "reasoning", text } }),
    tool: (name, ok, n) => {
      const item = { id: `item_tool_${n}`, type: "command_execution", command: name };
      out({ type: "item.started", item: { ...item, status: "in_progress" } });
      out({
        type: "item.completed",
        item: { ...item, aggregated_output: `ran ${name}`, exit_code: ok ? 0 : 1 },
      });
    },
    plan: (entries) =>
      out({
        type: "item.completed",
        item: {
          id: "item_plan",
          type: "todo_list",
          items: entries.map((text, i) => ({ text, completed: i === 0 })),
        },
      }),
    finish: () =>
      out({
        type: "turn.completed",
        usage: { input_tokens: 10, cached_input_tokens: 4, output_tokens: 5 },
      }),
    fail: (_, message) => {
      out({ type: "error", message: `${message} (retrying)` });
      out({ type: "turn.failed", error: { message } });
    },
  },
  gemini: {
    start: (id) => {
      print("Loaded cached credentials.\n");
      out({ type: "init", session_id: id, model: "fake" });
    },
    text: (text) => {
      for (const part of fragments(text)) {
        out({ type: "message", role: "assistant", content: part, delta: true });
      }
    },
    thought: () => {},
    tool: (name, ok, n) => {
      out({ type: "tool_use", tool_name: name, tool_id: `t${n}`, parameters: { n } });
      out({
        type: "tool_result",
        tool_id: `t${n}`,
        status: ok ? "success" : "error",
        ...(ok ? { output: `ran ${name}` } : { error: { message: `${name} failed` } }),
      });
    },
    plan: () => {},
    finish: () =>
      out({
        type: "result",
        status: "success",
        stats: { total_tokens: 15, input_tokens: 10, output_tokens: 5 },
      }),
    fail: (_, message) =>
      out({
        type: "result",
        status: "error",
        error: { message },
        stats: { total_tokens: 15, input_tokens: 10, output_tokens: 5 },
      }),
  },
  cursor: {
    start: (id) => out({ type: "system", subtype: "init", session_id: id }),
    text: (text) =>
      out({ type: "assistant", message: { content: [{ type: "text", text }] }, session_id: "" }),
    thought: () => {},
    tool: (name, ok, n) => {
      out({
        type: "tool_call",
        subtype: "started",
        call_id: `c${n}`,
        tool_call: { shellToolCall: { command: name } },
      });
      out({
        type: "tool_call",
        subtype: "completed",
        call_id: `c${n}`,
        tool_call: {
          shellToolCall: {
            result: ok ? { success: { output: `ran ${name}` } } : { error: { message: "failed" } },
          },
        },
      });
    },
    plan: () => {},
    finish: (id, reply) =>
      out({ type: "result", subtype: "success", is_error: false, result: reply, session_id: id }),
    fail: (id, message) =>
      out({ type: "result", subtype: "error", is_error: true, result: message, session_id: id }),
  },
  antigravity: {
    start: (id) => out({ event: "init", conversation_id: id }),
    text: (text) => {
      for (const part of fragments(text)) {
        out({
          event: "step_update",
          step_update: { step_type: "agent_response", text_delta: part },
        });
      }
    },
    thought: () => {},
    tool: (name, ok, n) => {
      const base = { step_index: n, step_type: "tool", tool_name: name };
      out({
        event: "step_update",
        step_update: { ...base, state: "ACTIVE", tool_info: { name, parameters: { n } } },
      });
      out({
        event: "step_update",
        step_update: {
          ...base,
          state: "DONE",
          tool_info: ok ? { name, output: `ran ${name}` } : { name, error: `${name} failed` },
        },
      });
    },
    plan: () => {},
    finish: (id, reply) =>
      out({
        event: "result",
        result: {
          conversation_id: id,
          status: "SUCCESS",
          response: reply,
          usage: { input_tokens: 10, output_tokens: 4, thinking_tokens: 1 },
        },
      }),
    fail: (id, message) =>
      out({
        event: "result",
        result: {
          conversation_id: id,
          status: "ERROR",
          error: message,
          usage: { input_tokens: 10, output_tokens: 4, thinking_tokens: 1 },
        },
      }),
  },
};

const MARKERS = new Set([
  "reply",
  "reply-bytes",
  "think",
  "tool",
  "tool-fail",
  "plan",
  "delay",
  "fail",
  "crash",
  "echo-session",
  "echo-prompt",
  "echo-argv",
  "echo-env",
  "echo-var",
  "leave-child",
  "after-done",
  "lost-session",
  "mcp",
]);

/**
 * The whole of stdin. On windows-latest `await Bun.stdin.text()` let the fake exit 0 before
 * the prompt arrived, with nothing printed; the stream reader, which the ACP fake uses there,
 * keeps the process alive until the input ends.
 */
async function readStdin(): Promise<string> {
  const decoder = new TextDecoder();
  let text = "";
  // An input that never ends would only time the test out; this says what had come by then.
  const watchdog = setTimeout(() => {
    console.error(`fake cli: stdin did not end within 5 s; ${text.length} characters had come`);
    process.exit(4);
  }, 5_000);
  watchdog.unref();
  for await (const chunk of Bun.stdin.stream()) text += decoder.decode(chunk, { stream: true });
  clearTimeout(watchdog);
  return text + decoder.decode();
}

async function main(): Promise<void> {
  if (argv[0] === "--version") {
    console.log("fake-cli 1.0.0");
    return;
  }
  if (argv[0] === "login" && argv[1] === "status") {
    console.log("Logged in");
    return;
  }
  if (argv[0] === "app-server" || argv[0] === "models") {
    throw new Error("The fake CLI has no model discovery service.");
  }
  const dialect = DIALECTS[format];
  if (!dialect) throw new Error(`unknown format "${format}"`);
  const fromStdin = format === "codex" || format === "gemini";
  const prompt = fromStdin ? await readStdin() : (argv.at(-1) ?? "");
  if (prompt.trim() === "silent") process.exit(0);

  const resumeId =
    format === "codex"
      ? (argv[argv.indexOf("resume") + 1] ?? null)
      : flagValue("--resume", "--conversation");
  const resumed = format === "codex" ? argv.includes("resume") : resumeId !== null;
  const sessionId =
    (format === "codex" && !resumed ? null : resumeId) ??
    flagValue("--session-id") ??
    `${format}-session-${process.pid}`;

  // Some CLIs refuse before they create a session (Gemini CLI on an account it no longer serves).
  const refusal = prompt.match(/^refuse:\s*(.*)$/m)?.[1];
  if (refusal !== undefined) {
    console.error(
      `${refusal}\n    at setupUser (file:///fake/cli.js:10:5)\n    at main (file:///fake/cli.js:20:3)`,
    );
    process.exit(1);
  }
  // A real CLI whose session record is gone refuses every resume.
  if (resumed && /^lost-session$/m.test(prompt)) {
    console.error(`Error: thread/resume failed: no rollout found for thread id ${resumeId}`);
    process.exit(1);
  }
  dialect.start(sessionId);
  const replies: string[] = [];
  let n = 0;
  let marked = false;
  const afterDone: string[] = [];
  for (const raw of prompt.split(/\r?\n/)) {
    const line = raw.trim();
    const [, marker, rest = ""] = line.match(/^([a-z-]+):\s*(.*)$/) ?? [null, line, ""];
    if (marker && MARKERS.has(marker)) marked = true;
    switch (marker) {
      case "reply":
        replies.push(rest);
        break;
      case "reply-bytes":
        replies.push(longText(Number(rest)));
        break;
      case "think":
        dialect.thought(rest);
        break;
      case "tool":
      case "tool-fail":
        dialect.tool(rest, marker === "tool", n++);
        break;
      case "plan":
        dialect.plan(rest.split(";").map((s) => s.trim()));
        break;
      case "delay":
        await Bun.sleep(Number(rest));
        break;
      case "fail":
        dialect.fail(sessionId, rest);
        await exit(1);
        break;
      case "crash":
        console.error("fake cli: crashing on request");
        await exit(3);
        break;
      case "echo-session":
        replies.push(`session ${sessionId} resumed=${resumed}`);
        break;
      case "echo-prompt":
        replies.push(prompt.trim());
        break;
      case "echo-env": {
        const env = Object.fromEntries(
          Object.entries(process.env).filter(
            ([name]) => format !== "codex" || !/KEY|SECRET|TOKEN/i.test(name),
          ),
        );
        const command = [
          process.execPath,
          "-e",
          "delete process.env.BUN_BE_BUN; console.log(JSON.stringify(process.env))",
        ];
        env.BUN_BE_BUN = "1";
        replies.push(Bun.spawnSync(command, { env, stdout: "pipe" }).stdout.toString().trim());
        break;
      }
      case "echo-var": {
        const value = process.env[rest];
        replies.push(value === undefined ? `env:${rest} unset` : `env:${rest}=${value}`);
        break;
      }
      case "leave-child": {
        const helper = Bun.spawn([process.execPath, "-e", `Bun.sleepSync(${Number(rest)})`], {
          env: { ...process.env, BUN_BE_BUN: "1" },
          stdin: "ignore",
          stdout: "inherit",
          stderr: "inherit",
        });
        replies.push(`left ${helper.pid}`);
        break;
      }
      case "after-done":
        afterDone.push(rest);
        break;
      case "echo-argv":
        replies.push(JSON.stringify(argv.slice(0, fromStdin ? undefined : -1)));
        break;
      case "mcp": {
        const [tool = "", ...json] = rest.split(" ");
        replies.push(
          `mcp:${tool} -> ${await callMcpTool(tool, JSON.parse(json.join(" ") || "{}"))}`,
        );
        break;
      }
    }
  }
  // A prompt with no marker in a test usually means it did not arrive whole: say what came,
  // on stderr (shown when the turn fails) and in the reply (shown in a test's diff).
  const received = `${Buffer.byteLength(prompt, "utf8")} bytes from ${fromStdin ? "stdin" : "the last argument"}: ${JSON.stringify(prompt.slice(0, 200))}; arguments ${JSON.stringify(argv)}`;
  if (!marked) console.error(`fake cli: no marker in ${received}`);
  const reply = replies.length > 0 ? replies.join("\n") : `OK (no marker in ${received})`;
  dialect.text(reply);
  dialect.finish(sessionId, reply);
  for (const text of afterDone) dialect.text(text);
  // A helper left behind must not keep the fake itself alive.
  await exit(0);
}

main().catch((error: unknown) => {
  console.error(`fake cli: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(2);
});
