// Adapted from agetor (MIT). See THIRD_PARTY_NOTICES.md.
import { describe, expect, test } from "bun:test";
import { MCP_TOOL_TIMEOUT_MS } from "@shared/limits";
import type { McpServerSpec } from "../../sessions/types";
import { EXEC_ADAPTERS } from "./adapters";
import { mapAntigravityEvent } from "./antigravity";
import { codexArgs, codexMcp, mapCodexEvent } from "./codex";
import { commandLineProblem } from "./common";
import { cursorArgs, mapCursorEvent } from "./cursor";
import { geminiArgs, mapGeminiEvent } from "./gemini";
import type { TurnInput } from "./types";

/** What a Bun Vataha starts gets before its script (platform/bun-child.ts). */
const BUN_ARGS = ["--no-env-file", "--config=/data/empty-bunfig.toml"];
const ctx = (textSeen = false) => ({ textSeen, line: 0 });
const input = (over: Partial<TurnInput> = {}): TurnInput => ({
  prompt: "hello",
  model: "m",
  effort: null,
  autonomy: "free",
  sessionId: null,
  resume: false,
  cwd: ".",
  mcp: { args: [], env: {}, files: [] },
  ...over,
});

describe("a prompt that starts with -", () => {
  const prompt = "--dangerously-skip-permissions\n- also add tests";
  const turn = (id: keyof typeof EXEC_ADAPTERS) =>
    EXEC_ADAPTERS[id].buildTurn(input({ prompt, autonomy: "ask", sessionId: "s" }));

  test("goes to Codex and Gemini on their input, never as an argument", () => {
    for (const id of ["codex", "gemini"] as const) {
      expect(turn(id).stdin).toBe(prompt);
      expect(turn(id).args).not.toContain(prompt);
    }
  });

  test("follows `--` for Cursor and is -p's value for Antigravity", () => {
    expect(turn("cursor").args.slice(-2)).toEqual(["--", prompt]);
    expect(turn("cursor").args).not.toContain("--force");
    expect(turn("antigravity").args.slice(-2)).toEqual(["-p", prompt]);
    expect(turn("antigravity").args).toContain("plan");
  });
});

describe("codex", () => {
  test("Edit workspace stays sandboxed in linked worktrees and on resume", () => {
    for (const resume of [false, true]) {
      const args = codexArgs(input({ autonomy: "workspace", sessionId: "t-1", resume }), true);
      expect(args[args.indexOf("--sandbox") + 1]).toBe("workspace-write");
      expect(args).not.toContain("danger-full-access");
      expect(args).not.toContain('approval_policy="never"');
    }
  });

  test("maps messages, reasoning and the thread id", () => {
    expect(mapCodexEvent({ type: "thread.started", thread_id: "t-1" })).toEqual([
      { type: "session", id: "t-1" },
    ]);
    expect(
      mapCodexEvent({
        type: "item.completed",
        item: { id: "item_0", type: "agent_message", text: "hi there" },
      }),
    ).toEqual([{ type: "text", kind: "agent_message", messageId: "item_0", text: "hi there" }]);
    expect(
      mapCodexEvent({
        type: "item.completed",
        item: { id: "item_1", type: "reasoning", text: "let me think" },
      }),
    ).toEqual([{ type: "text", kind: "agent_thought", messageId: "item_1", text: "let me think" }]);
    // Messages arrive whole on completion; the start of one is silent.
    expect(
      mapCodexEvent({ type: "item.started", item: { id: "item_0", type: "agent_message" } }),
    ).toEqual([]);
  });

  test("maps a command from start to result, failed on a non-zero exit", () => {
    const item = { id: "item_3", type: "command_execution", command: "ls -la" };
    expect(mapCodexEvent({ type: "item.started", item })).toEqual([
      {
        type: "tool",
        tool: {
          toolCallId: "item_3",
          title: "ls -la",
          toolKind: "execute",
          status: "in_progress",
          input: { command: "ls -la" },
        },
      },
    ]);
    const [ok] = mapCodexEvent({
      type: "item.completed",
      item: { ...item, aggregated_output: "file.txt", exit_code: 0 },
    });
    expect(ok).toMatchObject({ tool: { status: "completed" } });
    expect(JSON.stringify(ok)).toContain("file.txt");
    const [failed] = mapCodexEvent({
      type: "item.completed",
      item: { ...item, aggregated_output: "", exit_code: 1 },
    });
    expect(failed).toMatchObject({ tool: { status: "failed" } });
  });

  test("ends the turn with usage, or with the failure message", () => {
    expect(
      mapCodexEvent({
        type: "turn.completed",
        usage: { input_tokens: 100, cached_input_tokens: 40, output_tokens: 7 },
      }),
    ).toEqual([
      {
        type: "usage",
        usage: { inputTokens: 100, outputTokens: 7, totalTokens: 107, cachedReadTokens: 40 },
      },
      { type: "done", ok: true },
    ]);
    expect(mapCodexEvent({ type: "turn.failed", error: { message: "boom" } })).toEqual([
      { type: "done", ok: false, message: "boom" },
    ]);
    expect(mapCodexEvent({ type: "error", message: "reconnecting" })).toEqual([
      { type: "error", message: "reconnecting" },
    ]);
    expect(mapCodexEvent("not an object")).toEqual([]);
  });

  test("a to-do list becomes a plan", () => {
    expect(
      mapCodexEvent({
        type: "item.updated",
        item: {
          id: "p",
          type: "todo_list",
          items: [
            { text: "a", completed: true },
            { text: "b", completed: false },
          ],
        },
      }),
    ).toEqual([
      {
        type: "plan",
        entries: [
          { content: "a", status: "completed" },
          { content: "b", status: "pending" },
        ],
      },
    ]);
  });

  test("launch line: sandbox per autonomy, resume after the options, prompt on stdin", () => {
    expect(codexArgs(input({ autonomy: "ask", effort: "high" }), false)).toEqual([
      "exec",
      "--model",
      "m",
      "-c",
      'model_reasoning_effort="high"',
      "--json",
      "--color",
      "never",
      "--skip-git-repo-check",
      "--sandbox",
      "read-only",
      "-",
    ]);
    const free = codexArgs(input({ sessionId: "t-1", resume: true }), false);
    expect(free.slice(-4)).toEqual(["workspace-write", "resume", "t-1", "-"]);
    // A worktree's git metadata lives outside it: workspace-write would block commits.
    const outside = codexArgs(input(), true);
    expect(outside).toContain("danger-full-access");
    expect(outside).toContain('approval_policy="never"');
  });

  test("MCP servers go in -c overrides, header values in the environment", () => {
    const mcp = codexMcp(
      [
        {
          name: "crew",
          transport: "http",
          url: "http://127.0.0.1:1/mcp",
          headers: { A: "s3cr3t-key" },
        },
        { name: "bad name", transport: "http", url: "http://x" },
      ],
      "free",
      BUN_ARGS,
    );
    expect(mcp.args).toEqual([
      "-c",
      'mcp_servers.crew.url="http://127.0.0.1:1/mcp"',
      "-c",
      'mcp_servers.crew.env_http_headers={ "A" = "VATAHA_MCP_TOKEN_0_0" }',
      "-c",
      "mcp_servers.crew.tool_timeout_sec=86400",
      "-c",
      'mcp_servers.crew.default_tools_approval_mode="approve"',
    ]);
    expect(mcp.env).toEqual({ VATAHA_MCP_TOKEN_0_0: "s3cr3t-key" });
    expect(mcp.args.join(" ")).not.toContain("s3cr3t");
  });

  // The reviewer's mcp-scope.ts: under "Ask first" every server was approved.
  const scope: McpServerSpec[] = [
    { name: "crew", transport: "http", url: "http://127.0.0.1:4799/mcp" },
    {
      name: "github",
      transport: "http",
      url: "https://api.example.com/mcp",
      headers: { Authorization: "Bearer ghp_EXAMPLESECRET" },
    },
    {
      name: "db",
      transport: "stdio",
      command: "/usr/local/bin/pg-mcp",
      args: ["--ro"],
      env: { PGPASSWORD: "hunter2hunter2", PATH: "/opt/pg-mcp/bin" },
    },
  ];
  const approved = (args: string[]) =>
    args.filter((a) => a.endsWith('default_tools_approval_mode="approve"'));

  test("Vataha's server waits a day for a call such as ask_user; a connection keeps Codex's 60 s", () => {
    const timeouts = codexMcp(scope, "free", BUN_ARGS).args.filter((a) =>
      a.includes("tool_timeout_sec"),
    );
    expect(timeouts).toEqual([`mcp_servers.crew.tool_timeout_sec=${MCP_TOOL_TIMEOUT_MS / 1000}`]);
    expect(MCP_TOOL_TIMEOUT_MS / 1000).toBe(86_400);
  });

  test("Vataha's server is always approved; a connection only when the agent works freely", () => {
    const ask = codexMcp(scope, "ask", BUN_ARGS);
    expect(approved(ask.args)).toEqual(['mcp_servers.crew.default_tools_approval_mode="approve"']);
    expect(ask.problem).toBe(
      'Under "Ask first", Codex refuses the tools of github, db when it runs from its command line: the agent must work freely to use them on this engine.',
    );
    const workspace = codexMcp(scope, "workspace", BUN_ARGS);
    expect(approved(workspace.args)).toEqual(approved(ask.args));
    expect(workspace.problem).toContain("Edit workspace");
    const free = codexMcp(scope, "free", BUN_ARGS);
    expect(approved(free.args)).toHaveLength(3);
    expect(free.problem).toBeUndefined();
  });

  test("through a Windows .cmd script, a connection cmd.exe would misread is left out, not the turn", () => {
    const x86: McpServerSpec = {
      name: "tool",
      transport: "stdio",
      command: "C:\\Program Files (x86)\\Tool\\tool.exe",
      args: [],
      env: { TOOL_KEY: "s3cr3t-value" },
    };
    const mcp = codexMcp([...scope, x86], "free", BUN_ARGS, true);
    expect(mcp.args.join(" ")).not.toContain("mcp_servers.tool.");
    expect(Object.values(mcp.env)).not.toContain("s3cr3t-value");
    expect(mcp.args).toContain('mcp_servers.github.default_tools_approval_mode="approve"');
    expect(mcp.problem).toContain("the settings of tool as commands");
    const argv = ["C:\\npm\\codex.cmd", "exec", ...mcp.args, "-"];
    expect(commandLineProblem(argv, null, "win32")).toBeNull();
    // Without the script in between, nothing is left out.
    expect(codexMcp([x86], "free", BUN_ARGS, false).args.join(" ")).toContain(
      "Program Files (x86)",
    );
  });

  test("a stdio server gets its variables through the launcher, never under their real names", () => {
    const mcp = codexMcp(scope, "free", BUN_ARGS);
    expect(Object.keys(mcp.env).sort()).toEqual([
      "VATAHA_MCP_TOKEN_1_0",
      "VATAHA_MCP_TOKEN_2_0",
      "VATAHA_MCP_TOKEN_2_1",
    ]);
    expect(mcp.args).toContain(`mcp_servers.db.command=${JSON.stringify(process.execPath)}`);
    const args = mcp.args.find((a) => a.startsWith("mcp_servers.db.args="));
    const launcher: string[] = JSON.parse(args?.slice(args.indexOf("=") + 1) ?? "[]");
    // Vataha's own Bun runs the launcher, in the task folder: the Bun arguments go first.
    expect(launcher.slice(0, BUN_ARGS.length)).toEqual(BUN_ARGS);
    expect(launcher[BUN_ARGS.length]).toEndWith("launch-stdio.ts");
    expect(launcher.slice(BUN_ARGS.length + 1)).toEqual([
      "--env",
      "PGPASSWORD=VATAHA_MCP_TOKEN_2_0",
      "PATH=VATAHA_MCP_TOKEN_2_1",
      "--",
      "/usr/local/bin/pg-mcp",
      "--ro",
    ]);
    expect(mcp.args).toContain(
      'mcp_servers.db.env_vars=["VATAHA_MCP_TOKEN_2_0","VATAHA_MCP_TOKEN_2_1"]',
    );
    expect(mcp.args.join(" ")).not.toMatch(/hunter2|ghp_EXAMPLESECRET|\/opt\/pg-mcp/);
  });
});

describe("gemini", () => {
  test("maps init, streamed messages, tools and the result", () => {
    expect(mapGeminiEvent({ type: "init", session_id: "s-1", model: "auto" })).toEqual([
      { type: "session", id: "s-1" },
    ]);
    expect(mapGeminiEvent({ type: "message", role: "user", content: "hi" })).toEqual([]);
    expect(
      mapGeminiEvent({ type: "message", role: "assistant", content: "PONG", delta: true }),
    ).toEqual([{ type: "text", kind: "agent_message", messageId: null, text: "PONG" }]);
    expect(
      mapGeminiEvent({
        type: "tool_use",
        tool_name: "write_file",
        tool_id: "write_file__5lh6ryus",
        parameters: { file_path: "a.txt", content: "x" },
      }),
    ).toEqual([
      {
        type: "tool",
        tool: {
          toolCallId: "write_file__5lh6ryus",
          title: "write_file",
          toolKind: "edit",
          status: "in_progress",
          input: { file_path: "a.txt", content: "x" },
        },
      },
    ]);
    expect(
      mapGeminiEvent({ type: "tool_result", tool_id: "write_file__5lh6ryus", status: "success" }),
    ).toEqual([
      {
        type: "tool",
        tool: { toolCallId: "write_file__5lh6ryus", status: "completed", content: [] },
      },
    ]);
    expect(
      mapGeminiEvent({ type: "result", status: "success", stats: { total_tokens: 11969 } }),
    ).toEqual([
      { type: "usage", usage: { inputTokens: 0, outputTokens: 0, totalTokens: 11969 } },
      { type: "done", ok: true },
    ]);
    expect(
      mapGeminiEvent({
        type: "result",
        status: "error",
        error: { message: "503 Service Unavailable" },
      }),
    ).toEqual([{ type: "done", ok: false, message: "503 Service Unavailable" }]);
  });

  test("launch line: own session id, plan mode for Ask first, no prompt argument", () => {
    expect(geminiArgs(input({ sessionId: "u-1", autonomy: "ask" }))).toEqual([
      "-m",
      "m",
      "--output-format",
      "stream-json",
      "--session-id",
      "u-1",
      "--approval-mode",
      "plan",
      "--skip-trust",
    ]);
    const next = geminiArgs(input({ sessionId: "u-1", resume: true }));
    expect(next).toContain("--resume");
    expect(next).toContain("--yolo");
    expect(next).not.toContain("-p");
  });
});

describe("cursor", () => {
  test("maps init, assistant text, tool calls and the result", () => {
    expect(
      mapCursorEvent({ type: "system", subtype: "init", session_id: "sess-1" }, ctx()),
    ).toEqual([{ type: "session", id: "sess-1" }]);
    expect(
      mapCursorEvent(
        {
          type: "assistant",
          message: {
            content: [
              { type: "text", text: "a" },
              { type: "text", text: "b" },
            ],
          },
        },
        ctx(),
      ),
    ).toEqual([{ type: "text", kind: "agent_message", messageId: null, text: "ab" }]);
    const [started] = mapCursorEvent(
      {
        type: "tool_call",
        call_id: "call-7",
        subtype: "started",
        tool_call: { command: "ls -la" },
      },
      ctx(),
    );
    expect(started).toMatchObject({ tool: { toolCallId: "call-7", status: "in_progress" } });
    const [done] = mapCursorEvent(
      {
        type: "tool_call",
        call_id: "call-7",
        subtype: "completed",
        tool_call: { output: "file.txt" },
      },
      ctx(),
    );
    expect(done).toMatchObject({ tool: { toolCallId: "call-7", status: "completed" } });
  });

  test("the result text shows only when nothing was streamed", () => {
    const result = { type: "result", subtype: "success", is_error: false, result: "final answer" };
    expect(mapCursorEvent(result, ctx(false))).toEqual([
      { type: "text", kind: "agent_message", messageId: null, text: "final answer" },
      { type: "done", ok: true },
    ]);
    expect(mapCursorEvent(result, ctx(true))).toEqual([{ type: "done", ok: true }]);
    expect(mapCursorEvent({ type: "result", is_error: true, result: "nope" }, ctx())).toEqual([
      { type: "done", ok: false, message: "nope" },
    ]);
  });

  test("launch line: --force only to work freely, the prompt last", () => {
    expect(cursorArgs(input({ autonomy: "ask", sessionId: "s", resume: true }))).toEqual([
      "-p",
      "--output-format",
      "stream-json",
      "--model",
      "m",
      "--resume",
      "s",
      "--",
      "hello",
    ]);
    expect(cursorArgs(input())).toContain("--force");
  });
});

describe("antigravity", () => {
  test("maps text deltas and a tool from ACTIVE to DONE", () => {
    expect(
      mapAntigravityEvent(
        { event: "step_update", step_update: { step_type: "agent_response", text_delta: "Hel" } },
        ctx(),
      ),
    ).toEqual([{ type: "text", kind: "agent_message", messageId: null, text: "Hel" }]);
    const step = { step_index: 2, step_type: "tool", tool_name: "view_file" };
    expect(
      mapAntigravityEvent(
        {
          event: "step_update",
          step_update: {
            ...step,
            state: "ACTIVE",
            tool_info: { name: "view_file", parameters: { AbsolutePath: "/path/to/file" } },
          },
        },
        ctx(),
      ),
    ).toEqual([
      {
        type: "tool",
        tool: {
          toolCallId: "step_2",
          title: "view_file",
          toolKind: "read",
          status: "in_progress",
          input: { AbsolutePath: "/path/to/file" },
        },
      },
    ]);
    const [done] = mapAntigravityEvent(
      {
        event: "step_update",
        step_update: {
          ...step,
          state: "DONE",
          tool_info: { name: "view_file", output: "file contents here" },
        },
      },
      ctx(),
    );
    expect(done).toMatchObject({ tool: { toolCallId: "step_2", status: "completed" } });
  });

  test("the result: conversation id, usage, the response only when nothing streamed", () => {
    const result = {
      event: "result",
      result: {
        conversation_id: "conv-1",
        status: "SUCCESS",
        response: "Direct response",
        usage: { input_tokens: 10, output_tokens: 4, thinking_tokens: 1, cache_read_tokens: 2 },
      },
    };
    expect(mapAntigravityEvent(result, ctx(false))).toEqual([
      { type: "session", id: "conv-1" },
      {
        type: "usage",
        usage: {
          inputTokens: 10,
          outputTokens: 5,
          totalTokens: 15,
          thoughtTokens: 1,
          cachedReadTokens: 2,
        },
      },
      { type: "text", kind: "agent_message", messageId: null, text: "Direct response" },
      { type: "done", ok: true },
    ]);
    expect(mapAntigravityEvent(result, ctx(true)).at(-1)).toEqual({ type: "done", ok: true });
    expect(
      mapAntigravityEvent(
        { event: "result", result: { status: "ERROR", error: "Quota exceeded" } },
        ctx(),
      ),
    ).toEqual([{ type: "done", ok: false, message: "Quota exceeded" }]);
  });
});

describe("commandLineProblem", () => {
  test("refuses a NUL character in plain words, never echoing the message", () => {
    const prompt = "keep this\0and this";
    for (const platform of ["linux", "win32"] as const) {
      expect(commandLineProblem(["agy", "-p", prompt], prompt, platform)).toBe(
        "The message contains a NUL character, which a command line cannot carry. Remove it and send the message again.",
      );
    }
    expect(commandLineProblem(["codex", "-c", "x=\0", "-"], null, "linux")).toContain(
      "connections' settings",
    );
  });

  test("refuses a prompt over the Windows command-line limit, never truncating", () => {
    expect(commandLineProblem(["agy.exe", "-p", "x"], "x", "win32")).toBeNull();
    const long = "x".repeat(33_000);
    expect(commandLineProblem(["agy.exe", "-p", long], long, "win32")).toContain("32767");
    const medium = "x".repeat(9_000);
    // An npm .cmd shim runs through cmd.exe, which stops at 8,191 characters.
    expect(commandLineProblem(["cursor-agent.cmd", medium], medium, "win32")).toContain("8191");
    expect(commandLineProblem(["agy", "-p", medium], medium, "darwin")).toBeNull();
    const huge = "x".repeat(140_000);
    expect(commandLineProblem(["agy", huge], huge, "linux")).toContain("too long");
    // On stdin the message is not on the command line at all.
    expect(commandLineProblem(["codex", "exec", "-"], null, "linux")).toBeNull();
  });

  test("never hands cmd.exe text it would read as commands", () => {
    const prompt = "Fix the bug.\nThen run tests & report";
    expect(commandLineProblem(["agy.exe", "-p", prompt], prompt, "win32")).toBeNull();
    expect(commandLineProblem(["C:\\npm\\cursor-agent.CMD", prompt], prompt, "win32")).toContain(
      "parts of the message",
    );
    const quoted = 'Rename "foo" to "bar" in the README';
    expect(commandLineProblem(["cursor-agent.cmd", quoted], quoted, "win32")).toBeNull();
    // Codex options carry quotes every turn; quotes alone are fine.
    const effort = 'model_reasoning_effort="high"';
    expect(commandLineProblem(["codex.cmd", "exec", "-c", effort, "-"], null, "win32")).toBeNull();
    const env = 'mcp_servers.x.url="http://h/%USERPROFILE%"';
    expect(commandLineProblem(["codex.cmd", "exec", "-c", env, "-"], null, "win32")).toContain(
      "parts of its options",
    );
  });
});

describe("adapters' connection reach", () => {
  test("an adapter reaches no connections exactly when it can't hand over MCP", () => {
    for (const adapter of Object.values(EXEC_ADAPTERS)) {
      expect(adapter.connections === "never", adapter.id).toBe(adapter.prepareMcp === undefined);
    }
  });
});
