import type { Autonomy, ConnectionReach, Engine, EngineDriver } from "@shared/contracts";
import { supportsWorkspaceEdits } from "@shared/engine-kind";

export const EXEC_ASK_SENTENCE =
  "Never stops to ask, so with “Ask first” it can read but not change files.";

/** Command-line drivers cannot stop for permission under Ask first. */
export function autonomyLabel(autonomy: Autonomy, driver?: EngineDriver | null): string {
  if (autonomy === "workspace") return driver === "acp" ? "Requires Codex CLI" : "Edits workspace";
  if (autonomy === "free") return "Works freely";
  return driver === "exec" ? "Read-only" : "Asks first";
}

/** The same driver capability wording used by Settings and at the autonomy choice. */
export function autonomyHelp(engine: Engine | undefined, autonomy: Autonomy): string {
  if (!engine) return "Choose an engine to see how it handles autonomy.";
  if (autonomy === "workspace") {
    return supportsWorkspaceEdits(engine)
      ? "Codex can edit files and run tests in its workspace without asking. Review changes before committing."
      : "Edit workspace requires the Codex command line. Choose another autonomy setting.";
  }
  if (!engine.followsRules) {
    return autonomy === "ask"
      ? EXEC_ASK_SENTENCE
      : "Can change files and run commands without asking. Project rules cannot stop it.";
  }
  return autonomy === "ask"
    ? "Waits for your answer whenever its engine asks to edit a file or run a command."
    : "Allows its engine's requests to edit files and run commands without asking you.";
}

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
  if (engine.enabled === false) return { badge: "outline", label: "Disabled" };
  if (engine.adapter && engine.adapter.state !== "ready") {
    const labels = {
      missing: "Adapter needed",
      downloading: "Downloading adapter…",
      error: "Download failed",
    };
    return {
      badge: engine.adapter.state === "error" ? "warning" : "outline",
      label: labels[engine.adapter.state],
    };
  }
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
 * What each of an engine's drivers means for the user, from what the core reports for that
 * driver (`capabilities`): whether it can stop to ask, and which agents get connections. A
 * driver the core says nothing about claims only what holds for every engine on it: the
 * agent protocol can stop to ask, the command line never does (docs/ARCHITECTURE.md, 5).
 */
export function driverChoices(engine: Engine): DriverChoice[] {
  return engine.drivers.map((driver) => {
    const reported = engine.capabilities[driver];
    const asks = reported?.followsRules ?? driver === "acp";
    const lifetime =
      driver === "acp" ? "Stays running for the whole task" : "Starts again for every message";
    const sentences = [
      asks
        ? `${lifetime} and can stop to ask you before it acts.`
        : `${lifetime}. ${EXEC_ASK_SENTENCE}`,
    ];
    if (reported?.connections === "never") sentences.push(NO_MCP_SENTENCE);
    if (reported?.connections === "free-only") sentences.push(WORK_FREELY_SENTENCE);
    return { driver, label: DRIVER_LABEL[driver], sentence: sentences.join(" ") };
  });
}

/**
 * Which agents on this engine get the user's connections, as the core reports it for the
 * driver in use: every agent, only those set to “Work freely”, or none.
 */
export function connectionReach(engine: Engine): ConnectionReach {
  return engine.capabilities[engine.driver]?.connections ?? (engine.mcp ? "always" : "never");
}

/** Under the engines that don't give every agent connections, which it then refers to. */
export const AUDIENCE_SENTENCE =
  "Every agent whose engine can use connections gets every connection that is on (see above).";

/** Who gets a connection that is on, as rows and the dialog say it. */
export function connectionAudience(engines: readonly Engine[]): string {
  const limited = engines.some(
    (engine) => engine.status?.installed && connectionReach(engine) !== "always",
  );
  return limited ? "Agents whose engine can use connections" : "All agents";
}

/** What an engine without Vataha's MCP server cannot do. */
export const NO_MCP_SENTENCE = "It can't use connections, post in rooms or ask you questions.";
export const WORK_FREELY_SENTENCE =
  "It uses your connections only for agents set to “Work freely”: under “Ask first” it refuses their tools, and the session's first message says which. Vataha's own tools work either way.";
