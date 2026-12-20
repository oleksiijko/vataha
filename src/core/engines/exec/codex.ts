// Adapted from agetor (MIT). See THIRD_PARTY_NOTICES.md.
import { join } from "node:path";
import type { Autonomy, Usage } from "@shared/contracts";
import { MCP_TOOL_TIMEOUT_MS } from "@shared/limits";
import { BUILTIN_SERVER_NAME } from "../../mcp/builtin";
import { isSameOrInside } from "../../platform/paths";
import { resolveExecutable } from "../../platform/process";
import { isPackaged } from "../../platform/resources";
import type { McpServerSpec } from "../../sessions/types";
import type { ToolEvent } from "../acp-session";
import {
  cmdWouldRead,
  errorText,
  hiddenVar,
  isRecord,
  num,
  outputText,
  str,
  textContent,
} from "./common";
import type { ExecAdapter, ExecEvent, McpForTurn, TurnInput } from "./types";

/** MCP server names become TOML keys in `-c mcp_servers.<name>…`; anything else is skipped. */
const SAFE_NAME = /^[A-Za-z0-9_-]{1,64}$/;

/**
 * True when the git metadata of `cwd` lives outside it (a linked worktree, or a folder inside a
 * repository): codex's workspace-write sandbox would then block commits, whose objects and refs
 * land in the shared `.git`. Any failure (no git, not a repository) answers false.
 */
export function gitMetadataOutside(cwd: string): boolean {
  const git = resolveExecutable("git");
  if (!git) return false;
  try {
    const result = Bun.spawnSync([git, "rev-parse", "--path-format=absolute", "--git-common-dir"], {
      cwd,
      stdout: "pipe",
      stderr: "ignore",
    });
    if (result.exitCode !== 0) return false;
    return !isSameOrInside(result.stdout.toString().trim(), cwd);
  } catch {
    return false;
  }
}

/**
 * Run by `process.execPath` with the Bun arguments, since Codex starts it in the task folder:
 * starts a stdio server with its own variables (launch-stdio.ts).
 */
const LAUNCH_STDIO = join(import.meta.dir, "launch-stdio.ts");

/**
 * `-c` overrides that add MCP servers to this invocation only. Header and environment values
 * travel in hidden environment variables (`env_http_headers`, `env_vars`), never in the
 * arguments; a stdio server gets its variables under their real names through
 * launch-stdio.ts, so they never reach Codex or the commands its agent runs. Vataha's own
 * server is approved (Vataha gates its tools); a connection only when the agent works freely,
 * since a headless turn refuses a tool it would have to ask about. When Codex runs through a
 * Windows `.cmd` script, a connection whose settings cmd.exe would read as commands is left out.
 */
export function codexMcp(
  specs: McpServerSpec[],
  autonomy: Autonomy,
  bunArgs: string[],
  cmdShim = false,
): McpForTurn {
  const args: string[] = [];
  const env: Record<string, string> = {};
  const withheld: string[] = [];
  const leftOut: string[] = [];
  specs.forEach((spec, i) => {
    if (!SAFE_NAME.test(spec.name)) return;
    const key = `mcp_servers.${spec.name}`;
    const own: string[] = [];
    const ownEnv: Record<string, string> = {};
    const set = (field: string, value: unknown) =>
      own.push("-c", `${key}.${field}=${JSON.stringify(value)}`);
    const hide = (values: Record<string, string> | undefined) =>
      Object.entries(values ?? {}).map(([name, value], j) => {
        const variable = hiddenVar(i, j);
        ownEnv[variable] = value;
        return [name, variable] as const;
      });
    if (spec.transport === "http") {
      set("url", spec.url);
      const headers = hide(spec.headers);
      if (headers.length > 0) {
        const pairs = headers.map(
          ([name, variable]) => `${JSON.stringify(name)} = ${JSON.stringify(variable)}`,
        );
        own.push("-c", `${key}.env_http_headers={ ${pairs.join(", ")} }`);
      }
    } else {
      const vars = hide(spec.env);
      set("command", process.execPath);
      set("args", [
        ...bunArgs,
        isPackaged() ? "launch-stdio" : LAUNCH_STDIO,
        // Bun consumes a bare `--` immediately after a script when there are no variables.
        "--env",
        ...vars.map(([name, variable]) => `${name}=${variable}`),
        "--",
        spec.command,
        ...spec.args,
      ]);
      if (vars.length > 0)
        set(
          "env_vars",
          vars.map(([, variable]) => variable),
        );
    }
    if (cmdShim && own.some(cmdWouldRead)) {
      leftOut.push(spec.name);
      return;
    }
    // Codex gives up on a call after 60 s; ask_user waits for the user.
    if (spec.name === BUILTIN_SERVER_NAME) set("tool_timeout_sec", MCP_TOOL_TIMEOUT_MS / 1000);
    if (spec.name === BUILTIN_SERVER_NAME || autonomy === "free") {
      set("default_tools_approval_mode", "approve");
    } else {
      withheld.push(spec.name);
    }
    args.push(...own);
    Object.assign(env, ownEnv);
  });
  const problems = [
    ...(leftOut.length > 0
      ? [
          `Codex is installed as a Windows .cmd script, and cmd.exe would read parts of the settings of ${leftOut.join(", ")} as commands (% ! ^ & | < > or brackets, as in "Program Files (x86)"), so its turns run without them. Install Codex's own .exe, or switch it to its ACP driver in Settings → Engines.`,
        ]
      : []),
    ...(withheld.length > 0
      ? [
          `Under "${autonomy === "workspace" ? "Edit workspace" : "Ask first"}", Codex refuses the tools of ${withheld.join(", ")} when it runs from its command line: the agent must work freely to use them on this engine.`,
        ]
      : []),
  ];
  return { args, env, files: [], ...(problems.length > 0 ? { problem: problems.join("\n") } : {}) };
}

export function codexArgs(input: TurnInput, metadataOutside: boolean): string[] {
  const args = ["exec", "--model", input.model];
  if (input.effort) args.push("-c", `model_reasoning_effort=${JSON.stringify(input.effort)}`);
  args.push("--json", "--color", "never", "--skip-git-repo-check");
  if (input.autonomy === "ask") {
    args.push("--sandbox", "read-only");
  } else if (input.autonomy === "free" && metadataOutside) {
    // Granting the outside `.git` as a writable root is unreliable; run unsandboxed instead,
    // as "Work freely" does for other engines. `never`: a headless turn cannot ask.
    args.push("--sandbox", "danger-full-access", "-c", 'approval_policy="never"');
  } else {
    args.push("--sandbox", "workspace-write");
  }
  args.push(...input.mcp.args);
  // Options must come before `resume`, which takes no --sandbox of its own.
  if (input.resume && input.sessionId) args.push("resume", input.sessionId);
  args.push("-"); // the prompt comes on stdin
  return args;
}

function codexUsage(value: unknown): Usage | null {
  if (!isRecord(value)) return null;
  const input = num(value.input_tokens);
  const output = num(value.output_tokens);
  if (input === null || output === null) return null;
  const usage: Usage = { inputTokens: input, outputTokens: output, totalTokens: input + output };
  const cached = num(value.cached_input_tokens);
  if (cached !== null) usage.cachedReadTokens = Math.min(cached, input);
  const reasoning = num(value.reasoning_output_tokens);
  if (reasoning !== null) usage.thoughtTokens = reasoning;
  return usage;
}

/** A codex item that is a tool call, as a tool event (status from the event that carried it). */
function itemTool(item: Record<string, unknown>, id: string, completed: boolean): ToolEvent | null {
  const failed = item.status === "failed" || item.status === "declined";
  const done = completed ? (failed ? "failed" : "completed") : "in_progress";
  switch (item.type) {
    case "command_execution": {
      const command = str(item.command) ?? "command";
      const exitCode = num(item.exit_code);
      const tool: ToolEvent = {
        toolCallId: id,
        title: command,
        toolKind: "execute",
        status: completed && exitCode !== null && exitCode !== 0 ? "failed" : done,
        input: { command },
      };
      if (completed) tool.content = textContent(outputText(item.aggregated_output ?? item.output));
      return tool;
    }
    case "file_change": {
      const changes = Array.isArray(item.changes) ? item.changes.filter(isRecord) : [];
      const paths = changes.flatMap((c) => (str(c.path) ? [str(c.path) as string] : []));
      return {
        toolCallId: id,
        title: paths.length === 1 ? `Edit ${paths[0]}` : `Edit ${paths.length} files`,
        toolKind: "edit",
        status: done,
        input: { changes },
        locations: paths.map((path) => ({ path })),
      };
    }
    case "mcp_tool_call": {
      const tool: ToolEvent = {
        toolCallId: id,
        title: [str(item.server), str(item.tool)].filter(Boolean).join(".") || "MCP tool",
        toolKind: "other",
        status: done,
        input: item.arguments,
      };
      if (completed) {
        const error = errorText(item.error);
        tool.content = textContent(error ?? outputText(item.result));
        if (error) tool.status = "failed";
      }
      return tool;
    }
    case "web_search":
      return {
        toolCallId: id,
        title: `Search the web: ${str(item.query) ?? ""}`.trim(),
        toolKind: "fetch",
        status: done,
        input: { query: item.query },
      };
    default: {
      const { id: _id, type, ...rest } = item;
      return {
        toolCallId: id,
        title: str(type) ?? "Tool call",
        toolKind: "other",
        status: done,
        input: rest,
      };
    }
  }
}

/** One line of `codex exec --json` output. */
export function mapCodexEvent(event: unknown): ExecEvent[] {
  if (!isRecord(event)) return [];
  switch (event.type) {
    case "thread.started": {
      const id = str(event.thread_id);
      return id ? [{ type: "session", id }] : [];
    }
    case "turn.completed": {
      const usage = codexUsage(event.usage);
      return [...(usage ? [{ type: "usage" as const, usage }] : []), { type: "done", ok: true }];
    }
    case "turn.failed":
      return [
        {
          type: "done",
          ok: false,
          message: errorText(event.error) ?? "Codex reported the turn as failed",
        },
      ];
    case "error": {
      const message = errorText(event.message) ?? errorText(event.error);
      return message ? [{ type: "error", message }] : [];
    }
    case "item.started":
    case "item.updated":
    case "item.completed": {
      const item = isRecord(event.item) ? event.item : null;
      const id = item ? str(item.id) : null;
      if (!item || !id) return [];
      const completed = event.type === "item.completed";
      switch (item.type) {
        case "agent_message": {
          const text = str(item.text);
          return completed && text
            ? [{ type: "text", kind: "agent_message", messageId: id, text }]
            : [];
        }
        case "reasoning": {
          const text = str(item.text) ?? str(item.summary);
          return completed && text
            ? [{ type: "text", kind: "agent_thought", messageId: id, text }]
            : [];
        }
        case "error": {
          const message = errorText(item.message);
          return completed && message ? [{ type: "notice", level: "warning", text: message }] : [];
        }
        case "todo_list": {
          const items = Array.isArray(item.items) ? item.items.filter(isRecord) : [];
          const entries = items.map((entry) => ({
            content: str(entry.text) ?? "",
            status: entry.completed === true ? ("completed" as const) : ("pending" as const),
          }));
          return [{ type: "plan", entries }];
        }
        default: {
          const tool = itemTool(item, id, completed);
          return tool ? [{ type: "tool", tool }] : [];
        }
      }
    }
    default:
      return [];
  }
}

export const codexAdapter: ExecAdapter = {
  id: "codex",
  issuesSessionId: false,
  // codexMcp approves a connection's tools only for an agent that works freely.
  connections: "free-only",
  prepareMcp: (specs, _dir, autonomy, cmdShim, bunArgs) =>
    codexMcp(specs, autonomy, bunArgs, cmdShim),
  buildTurn(input) {
    const outside = input.autonomy === "free" && gitMetadataOutside(input.cwd);
    return { args: codexArgs(input, outside), stdin: input.prompt, env: {} };
  },
  mapEvent: (event) => mapCodexEvent(event),
};
