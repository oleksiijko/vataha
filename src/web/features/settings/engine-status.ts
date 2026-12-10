import type { Engine, EngineDriver, ExecAdapterId } from "@shared/contracts";

/** `badge` is the Badge variant: outline for nothing to say, a status tone otherwise. */
export type EngineHealth = {
  badge: "outline" | "default" | "success" | "warning";
  label: string;
};

/**
 * One chip for an engine, from what the core reported and nothing more: no status yet is
 * "Checking", and "Signed in" appears only when the engine itself said so.
 */
export function engineHealth(engine: Engine): EngineHealth {
  const status = engine.status;
  if (!status) return { badge: "outline", label: "Checking…" };
  if (!status.installed) return { badge: "outline", label: "Not installed" };
  if (status.problem) return { badge: "warning", label: "Not answering" };
  if (status.loggedIn === false) return { badge: "warning", label: "Not signed in" };
  if (status.notice) return { badge: "warning", label: "Needs attention" };
  if (status.loggedIn === true) return { badge: "success", label: "Signed in" };
  return { badge: "default", label: "Installed" };
}

export const DRIVER_LABEL: Record<EngineDriver, string> = {
  acp: "Agent protocol",
  exec: "Command line",
};

export type DriverChoice = { driver: EngineDriver; label: string; sentence: string };

/**
 * What each of an engine's drivers means for the user. For the driver in use the engine's
 * own flags decide; for another driver only what holds for every engine on it: the agent
 * protocol can stop to ask, the command line never does (docs/ARCHITECTURE.md, section 5).
 * Whether another driver reaches connections differs per engine, so it is not claimed
 * until that driver is in use and the core reports it.
 */
export function driverChoices(engine: Engine): DriverChoice[] {
  return engine.drivers.map((driver) => {
    const current = driver === engine.driver;
    const asks = current ? engine.asksPermission : driver === "acp";
    const lifetime =
      driver === "acp" ? "Stays running for the whole task" : "Starts again for every message";
    const sentences = [
      asks
        ? `${lifetime} and can stop to ask you before it acts.`
        : `${lifetime} and never stops to ask, so with “Ask first” it can read but not change files.`,
    ];
    const connections = current ? connectionReach(engine) : "unknown";
    if (connections === "none") sentences.push(NO_MCP_SENTENCE);
    if (connections === "work-freely") sentences.push(WORK_FREELY_SENTENCE);
    return { driver, label: DRIVER_LABEL[driver], sentence: sentences.join(" ") };
  });
}

/**
 * Command-line engines that refuse a connection's tools under “Ask first”: Codex approves
 * them only for an agent that works freely (`codexMcp`, exec/codex.ts). Gemini is handed
 * every connection, trusted, in both modes, so nothing is claimed for it.
 */
const WITHHOLDS_CONNECTIONS: ReadonlySet<ExecAdapterId> = new Set(["codex"]);

/**
 * Which agents on this engine get the user's connections: none without MCP; on a command
 * line that refuses them under “Ask first”, only agents set to “Work freely”; otherwise every
 * agent.
 */
export function connectionReach(engine: Engine): "all" | "work-freely" | "none" {
  if (!engine.mcp) return "none";
  const adapter = engine.driver === "exec" ? engine.exec?.adapter : undefined;
  return adapter && WITHHOLDS_CONNECTIONS.has(adapter) ? "work-freely" : "all";
}

/** Under the engines that don't give every agent connections, which it then refers to. */
export const AUDIENCE_SENTENCE =
  "Every agent whose engine can use connections gets every connection that is on (see above).";

/** Who gets a connection that is on, as rows and the dialog say it. */
export function connectionAudience(engines: readonly Engine[]): string {
  const limited = engines.some(
    (engine) => engine.status?.installed && connectionReach(engine) !== "all",
  );
  return limited ? "Agents whose engine can use connections" : "All agents";
}

/** What an engine without Vataha's MCP server cannot do. */
export const NO_MCP_SENTENCE = "It can't use connections, post in rooms or ask you questions.";
export const WORK_FREELY_SENTENCE =
  "It uses your connections only for agents set to “Work freely”: under “Ask first” it refuses their tools, and the session's first message says which. Vataha's own tools work either way.";

export type TextPart = { kind: "text" | "command"; value: string };

/**
 * Splits the core's hints ("Sign in with `codex login`.") into prose and the commands
 * between backticks, so each command can be shown as code with a copy button. A lone
 * backtick stays text.
 */
export function splitCommands(text: string): TextPart[] {
  const parts: TextPart[] = [];
  const pattern = /`([^`\n]+)`/g;
  let last = 0;
  for (const match of text.matchAll(pattern)) {
    const start = match.index;
    if (start > last) parts.push({ kind: "text", value: text.slice(last, start) });
    parts.push({ kind: "command", value: match[1] ?? "" });
    last = start + match[0].length;
  }
  if (last < text.length) parts.push({ kind: "text", value: text.slice(last) });
  return parts;
}
