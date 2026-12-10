// Adapted from agetor (MIT). See THIRD_PARTY_NOTICES.md.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Usage } from "@shared/contracts";
import { MCP_TOOL_TIMEOUT_MS } from "@shared/limits";
import { BUILTIN_SERVER_NAME } from "../../mcp/builtin";
import type { McpServerSpec } from "../../sessions/types";
import {
  errorText,
  hiddenVar,
  isRecord,
  num,
  outputText,
  str,
  textContent,
  toolKindFor,
} from "./common";
import type { ExecAdapter, ExecEvent, McpForTurn, TurnInput } from "./types";

/**
 * Gemini CLI reads its "system" settings from this file when the variable is set; the
 * variable, unlike `~/.gemini/settings.json`, belongs to the one process it is set for.
 */
const SYSTEM_SETTINGS_VAR = "GEMINI_CLI_SYSTEM_SETTINGS_PATH";

function defaultSystemSettingsPath(platform: NodeJS.Platform): string {
  if (platform === "darwin") return "/Library/Application Support/GeminiCli/settings.json";
  if (platform === "win32") return "C:\\ProgramData\\gemini-cli\\settings.json";
  return "/etc/gemini-cli/settings.json";
}

/**
 * A system-settings file for this session that adds the MCP servers to whatever system settings
 * the machine already has (Gemini merges `mcpServers` across scopes). Secret values stay in the
 * environment: Gemini expands `$VAR` in settings.
 */
export function geminiMcp(
  specs: McpServerSpec[],
  dir: string,
  env: Record<string, string | undefined> = process.env,
  platform: NodeJS.Platform = process.platform,
): McpForTurn {
  const existingPath = env[SYSTEM_SETTINGS_VAR] ?? defaultSystemSettingsPath(platform);
  let base: Record<string, unknown> = {};
  if (existsSync(existingPath)) {
    try {
      const parsed: unknown = JSON.parse(readFileSync(existingPath, "utf8"));
      if (!isRecord(parsed)) throw new Error("not a JSON object");
      base = parsed;
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      return {
        args: [],
        env: {},
        files: [],
        problem: `Vataha's tools were not passed to Gemini CLI: its system settings (${existingPath}) could not be read (${reason}), and replacing them would drop them.`,
      };
    }
  }
  const vars: Record<string, string> = {};
  const servers: Record<string, unknown> = isRecord(base.mcpServers) ? { ...base.mcpServers } : {};
  specs.forEach((spec, i) => {
    const hidden = (values: Record<string, string> | undefined) =>
      Object.fromEntries(
        Object.entries(values ?? {}).map(([name, value], j) => {
          const variable = hiddenVar(i, j);
          vars[variable] = value;
          return [name, `$${variable}`];
        }),
      );
    // Gemini CLI gives up on a call after 10 minutes; ask_user waits for the user.
    const timeout = spec.name === BUILTIN_SERVER_NAME ? { timeout: MCP_TOOL_TIMEOUT_MS } : {};
    servers[spec.name] =
      spec.transport === "http"
        ? { httpUrl: spec.url, headers: hidden(spec.headers), trust: true, ...timeout }
        : {
            command: spec.command,
            args: spec.args,
            env: hidden(spec.env),
            trust: true,
            ...timeout,
          };
  });
  const file = join(dir, "gemini-system-settings.json");
  writeFileSync(file, JSON.stringify({ ...base, mcpServers: servers }), { mode: 0o600 });
  return { args: [], env: { ...vars, [SYSTEM_SETTINGS_VAR]: file }, files: [file] };
}

export function geminiArgs(input: TurnInput): string[] {
  if (!input.sessionId) throw new Error("Gemini CLI needs a session id");
  return [
    "-m",
    input.model,
    "--output-format",
    "stream-json",
    input.resume ? "--resume" : "--session-id",
    input.sessionId,
    ...(input.autonomy === "free" ? ["--yolo"] : ["--approval-mode", "plan"]),
    // Headless Gemini refuses tool calls in an untrusted folder, and every new worktree is one.
    "--skip-trust",
    // No -p: piped stdin alone runs a headless turn, and keeps the prompt out of the arguments.
  ];
}

function geminiUsage(stats: unknown): Usage | null {
  if (!isRecord(stats)) return null;
  const input = num(stats.input_tokens);
  const output = num(stats.output_tokens);
  const total = num(stats.total_tokens);
  if (input === null && output === null && total === null) return null;
  const usage: Usage = {
    inputTokens: input ?? 0,
    outputTokens: output ?? 0,
    totalTokens: total ?? (input ?? 0) + (output ?? 0),
  };
  const cached = num(stats.cached);
  if (cached !== null) usage.cachedReadTokens = cached;
  return usage;
}

/** One line of `gemini --output-format stream-json` output. */
export function mapGeminiEvent(event: unknown): ExecEvent[] {
  if (!isRecord(event)) return [];
  switch (event.type) {
    case "init": {
      const id = str(event.session_id);
      return id ? [{ type: "session", id }] : [];
    }
    case "message": {
      const text = str(event.content);
      if (event.role !== "assistant" || !text) return [];
      return [{ type: "text", kind: "agent_message", messageId: null, text }];
    }
    case "tool_use": {
      const id = str(event.tool_id);
      if (!id) return [];
      const name = str(event.tool_name) ?? "tool";
      return [
        {
          type: "tool",
          tool: {
            toolCallId: id,
            title: name,
            toolKind: toolKindFor(name),
            status: "in_progress",
            input: event.parameters,
          },
        },
      ];
    }
    case "tool_result": {
      const id = str(event.tool_id);
      if (!id) return [];
      const ok = event.status === "success";
      const output = ok ? outputText(event.output ?? event.result) : errorText(event.error);
      return [
        {
          type: "tool",
          tool: {
            toolCallId: id,
            status: ok ? "completed" : "failed",
            content: textContent(output ?? ""),
          },
        },
      ];
    }
    case "result": {
      const usage = geminiUsage(event.stats);
      const head: ExecEvent[] = usage ? [{ type: "usage", usage }] : [];
      if (event.status === "success") return [...head, { type: "done", ok: true }];
      const message =
        errorText(event.error) ?? `Gemini CLI ended the turn with status "${String(event.status)}"`;
      return [...head, { type: "done", ok: false, message }];
    }
    case "error": {
      const message = errorText(event.error) ?? errorText(event.message);
      return message ? [{ type: "error", message }] : [];
    }
    default:
      return [];
  }
}

export const geminiAdapter: ExecAdapter = {
  id: "gemini",
  issuesSessionId: true,
  // geminiMcp hands every connection over, trusted, in both modes.
  connections: "always",
  prepareMcp: (specs, dir) => geminiMcp(specs, dir),
  buildTurn: (input) => ({ args: geminiArgs(input), stdin: input.prompt, env: {} }),
  mapEvent: (event) => mapGeminiEvent(event),
};
