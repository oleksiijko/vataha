import type { Autonomy, ConnectionReach, ExecAdapterId, Usage } from "@shared/contracts";
import type { McpServerSpec } from "../../sessions/types";
import type { EngineEvent } from "../acp-session";

/** What one JSON line of a CLI's output means for the turn. */
export type ExecEvent =
  | Extract<EngineEvent, { type: "text" | "tool" | "plan" | "notice" }>
  /** The CLI named its session (thread, conversation): the id to resume with. */
  | { type: "session"; id: string }
  | { type: "usage"; usage: Usage }
  /** A problem the CLI reported; the turn's error message when it fails without one. */
  | { type: "error"; message: string }
  /** The CLI's terminal event. */
  | { type: "done"; ok: true }
  | { type: "done"; ok: false; message: string };

/** Per-turn facts a mapper may need beyond the line itself. */
export interface MapContext {
  /** Assistant text was already emitted this turn (a final summary would repeat it). */
  textSeen: boolean;
  /** The line's index in this turn's output, for ids that must be unique. */
  line: number;
}

/** Vataha's built-in MCP server(s), as one CLI invocation takes them. */
export interface McpForTurn {
  args: string[];
  env: Record<string, string>;
  /** Files written for this session (removed when it closes). */
  files: string[];
  /** Why some or all servers cannot be used; said once, at the session's first turn. */
  problem?: string;
}

export interface TurnInput {
  prompt: string;
  model: string;
  /** null when the model takes no effort or the CLI has no flag for it. */
  effort: string | null;
  autonomy: Autonomy;
  /** The session to continue; null on the first turn of a CLI that names its own sessions. */
  sessionId: string | null;
  /** True when `sessionId` already exists on the CLI's side. */
  resume: boolean;
  cwd: string;
  mcp: McpForTurn;
}

export interface TurnCommand {
  /** Arguments after the CLI's own command. */
  args: string[];
  /** Written to stdin and closed; null when the prompt is an argument. */
  stdin: string | null;
  /** Added to the environment (MCP variables are added by the caller). */
  env: Record<string, string>;
}

/** One CLI's JSON-lines dialect: how to launch a turn and how to read its output. */
export interface ExecAdapter {
  id: ExecAdapterId;
  /** True when Vataha issues the session id up front instead of reading it from the output. */
  issuesSessionId: boolean;
  /**
   * Which agents get the user's connections through `prepareMcp`: "never" exactly when there
   * is no `prepareMcp` (checked by a test).
   */
  connections: ConnectionReach;
  /**
   * Hands MCP servers to one invocation without touching the user's configuration; absent
   * when the CLI has no way to. `dir` is a private folder for files it needs.
   */
  /**
   * `cmdShim`: the CLI runs through a Windows `.cmd` script, so cmd.exe reads its arguments.
   * `bunArgs` go before the script of a Bun it has the CLI start (platform/bun-child.ts).
   */
  prepareMcp?(
    specs: McpServerSpec[],
    dir: string,
    autonomy: Autonomy,
    cmdShim: boolean,
    bunArgs: string[],
  ): McpForTurn;
  buildTurn(input: TurnInput): TurnCommand;
  mapEvent(event: unknown, context: MapContext): ExecEvent[];
}
