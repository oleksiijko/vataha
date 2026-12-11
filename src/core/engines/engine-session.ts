import type { Autonomy, Engine, StopReason, Usage } from "@shared/contracts";
import type { McpServerSpec } from "../sessions/types";
import { AcpSession, type AcpSessionHandlers, type EngineChoices } from "./acp-session";
import { EXEC_CATALOGS } from "./catalog";
import { ExecSession } from "./exec/exec-session";

export interface TurnResult {
  stopReason: StopReason;
  usage: Usage | null;
}

/** One engine session as the session manager drives it, whichever driver runs it. */
export interface EngineSession {
  /** Runs one turn; resolves when the engine ends it, rejects with the engine's reason. */
  prompt(texts: string[]): Promise<TurnResult>;
  /** Ends the running turn; `prompt` then resolves `cancelled`. */
  cancel(): Promise<void>;
  /** False once the session can take no more turns (its process is gone, or it was closed). */
  readonly alive: boolean;
  /** Stops everything the session started. Safe to call more than once. */
  close(): Promise<void>;
}

export interface EngineSessionHandlers extends AcpSessionHandlers {
  /** The engine named its session after it opened (an exec engine does on its first turn). */
  onSessionId(engineSessionId: string): void;
}

export interface OpenEngineOptions {
  cwd: string;
  mcpServers: McpServerSpec[];
  /** The engine session to continue, or null for a new one. */
  resumeId: string | null;
  model: string | null;
  /** An ACP mode id, or for an exec engine a reasoning effort. */
  mode: string | null;
  /** An exec engine cannot ask, so "ask" runs it in its read-only mode. */
  autonomy: Autonomy;
  /** Only the MCP servers given and none of the engine's own tools; refused by an engine without `toolsOff`. */
  toolsOff?: boolean;
  /**
   * What goes before the script of every Bun Vataha starts in `cwd`, asked at each launch
   * (platform/bun-child.ts).
   */
  bunArgs: () => string[];
  handlers: EngineSessionHandlers;
  /** Aborting stops what is still starting. */
  signal?: AbortSignal;
}

export interface OpenedEngineSession {
  effectiveModel: string | null;
  effectiveMode: string | null;
  session: EngineSession;
  /** null until the engine names its session. */
  engineSessionId: string | null;
  /** True when nothing was continued (the preamble goes first). */
  fresh: boolean;
  notices: string[];
  /** Models and modes the engine reported, for the pickers; null when the catalog has them. */
  choices: EngineChoices | null;
}

/** Gemini CLI turning away an account Google no longer serves through it, with either driver. */
const GEMINI_ACCOUNT_REFUSED =
  /IneligibleTierError|no longer supported for Gemini Code Assist|Google no longer serves this account type/i;

/**
 * One plain sentence, with the way out, for an engine failure whose own text (often a stack)
 * says nothing the user can act on; null for any other failure.
 */
export function plainFailure(message: string): string | null {
  if (GEMINI_ACCOUNT_REFUSED.test(message)) {
    return "Google no longer serves this account type through Gemini CLI, so switch this agent to the Antigravity engine.";
  }
  return null;
}

const FAILURE_SUMMARIES: readonly [RegExp, string][] = [
  [
    /unauthori[sz]ed|authentication|invalid api.?key|not (?:logged|signed) in|\b401\b/i,
    "The engine could not sign in. Check its account in Settings → Engines, then retry.",
  ],
  [
    /rate.?limit|too many requests|\b429\b/i,
    "The engine reached a rate limit. Wait a moment, then retry.",
  ],
  [
    /quota|insufficient.?credits|billing/i,
    "The engine's account has no available usage. Check its quota, then retry.",
  ],
  [/timed? ?out|timeout|ETIMEDOUT/i, "The engine timed out. Check its connection, then retry."],
  [
    /ECONNRESET|ECONNREFUSED|ENOTFOUND|network|connection (?:lost|closed|failed)|disconnected/i,
    "The connection to the engine failed. Check the connection, then retry.",
  ],
  [
    /no such engine|command not found|not installed|executable.*not found/i,
    "The engine command is unavailable. Check Settings → Engines, then retry.",
  ],
  [
    /folder.*(?:missing|no longer exists)|ENOENT/i,
    "A required file or folder is missing. Open the task for details, then retry.",
  ],
  [
    /permission denied|EACCES/i,
    "The engine could not access a required file. Check its permissions, then retry.",
  ],
  [
    /context (?:window|length)|too many tokens/i,
    "The engine reached its context limit. Open the task to review the conversation.",
  ],
  [
    /setup command failed with exit code \d+\./i,
    "The setup command failed. Open the task to review its output, then retry.",
  ],
  [
    /another task|workspace|writer/i,
    "Another task is using this workspace. Open the task for details, then retry.",
  ],
  [
    /process.*(?:exited|stopped)|exit(?:ed)? (?:with )?code/i,
    "The engine process stopped unexpectedly. Open the task for details, then retry.",
  ],
];

/**
 * Triage is a public surface. Only known sentences leave here, never excerpts of an
 * engine error (which can contain arbitrary credentials, URLs, commands or user text).
 */
export function failureSummary(reason: string): string {
  const message = reason.replace(/\p{C}/gu, " ").replace(/\s+/gu, " ").trim();
  const known = plainFailure(message);
  return (
    known ??
    FAILURE_SUMMARIES.find(
      ([pattern, summary]) => message === summary || pattern.test(message),
    )?.[1] ??
    "The engine could not finish the turn. Open the task for details, then retry."
  ).slice(0, 180);
}

/** Opens a session with the driver the engine is set to. */
export async function openEngineSession(
  engine: Engine,
  options: OpenEngineOptions,
): Promise<OpenedEngineSession> {
  const { autonomy: _autonomy, toolsOff, ...acpOptions } = options;
  if (toolsOff) {
    if (engine.driver !== "acp" || !engine.toolsOff) {
      throw new Error(`${engine.label} cannot run with its own tools turned off`);
    }
    return AcpSession.open({ ...acpOptions, launch: engine.launch, meta: engine.toolsOff });
  }
  if (engine.driver === "acp") {
    return AcpSession.open({ ...acpOptions, launch: engine.launch });
  }
  const exec = engine.exec;
  if (!exec) throw new Error(`${engine.label} has no command-line driver`);
  const curated = new Map(EXEC_CATALOGS[exec.adapter].models.map((m) => [m.id, m]));
  return ExecSession.open({
    ...acpOptions,
    autonomy: options.autonomy,
    label: engine.label,
    launch: exec,
    version: engine.status?.version ?? null,
    // The engine lists what the account offers; the catalog adds version floors.
    models: engine.models.map((choice) => {
      const minVersion = curated.get(choice.id)?.minVersion;
      return {
        ...choice,
        efforts: engine.modeSupport[choice.id] ?? [],
        ...(minVersion ? { minVersion } : {}),
      };
    }),
  });
}
