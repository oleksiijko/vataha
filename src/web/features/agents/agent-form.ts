import {
  type Agent,
  type AgentColor,
  type AgentPatch,
  type Autonomy,
  agentColorSchema,
  type Engine,
  type NewAgent,
} from "@shared/contracts";
import { INSTRUCTIONS_MAX, NAME_MAX } from "@shared/limits";

/** What the editor holds while the user types; strings are trimmed only when saved. */
export type AgentDraft = {
  name: string;
  color: AgentColor;
  engineId: string;
  /** null: the engine's own default. */
  model: string | null;
  engineMode: string | null;
  autonomy: Autonomy;
  instructions: string;
};

export type DraftField = "name" | "engineId" | "instructions";
export type DraftErrors = Partial<Record<DraftField, string>>;

/** The two autonomy choices, each with the sentence that says what it means in practice. */
export const AUTONOMY: Record<Autonomy, { label: string; sentence: string }> = {
  ask: {
    label: "Ask first",
    sentence: "Waits for your answer whenever its engine asks to edit a file or run a command.",
  },
  free: {
    label: "Work freely",
    sentence: "Allows its engine's requests to edit files and run commands without asking you.",
  },
};

export const COLOR_LABEL: Record<AgentColor, string> = {
  red: "Red",
  orange: "Orange",
  amber: "Amber",
  green: "Green",
  teal: "Teal",
  blue: "Blue",
  violet: "Violet",
  pink: "Pink",
};

/** Whether an agent on this engine can work now, and if not, what fixes it. */
export type EngineReadiness =
  | { kind: "ready" }
  | { kind: "missing" }
  | { kind: "unchecked" }
  | { kind: "not_installed"; fix: string }
  | { kind: "problem"; message: string };

export function engineReadiness(engine: Engine | undefined): EngineReadiness {
  if (!engine) return { kind: "missing" };
  if (!engine.status) return { kind: "unchecked" };
  if (!engine.status.installed) return { kind: "not_installed", fix: engine.installHint };
  if (engine.status.problem) return { kind: "problem", message: engine.status.problem };
  return { kind: "ready" };
}

/** The colour fewest agents wear, in the design system's order (the core's own rule). */
export function freeColor(agents: readonly Agent[]): AgentColor {
  const uses = (color: AgentColor) => agents.filter((a) => a.color === color).length;
  return agentColorSchema.options.reduce((best, color) =>
    uses(color) < uses(best) ? color : best,
  );
}

/** A blank agent on the first engine that is ready, else the first engine. */
export function newDraft(engines: readonly Engine[], agents: readonly Agent[]): AgentDraft {
  const engine = engines.find((e) => engineReadiness(e).kind === "ready") ?? engines[0];
  return {
    name: "",
    color: freeColor(agents),
    engineId: engine?.id ?? "",
    model: null,
    engineMode: null,
    autonomy: "ask",
    instructions: "",
  };
}

export function draftFrom(agent: Agent): AgentDraft {
  return {
    name: agent.name,
    color: agent.color,
    engineId: agent.engineId,
    model: agent.model,
    engineMode: agent.engineMode,
    autonomy: agent.autonomy,
    instructions: agent.instructions,
  };
}

/**
 * Switches the engine. A model or mode the new engine does not offer goes back to the
 * engine's default, so an agent never keeps a choice that belongs to another engine.
 */
export function withEngine(draft: AgentDraft, engine: Engine | undefined): AgentDraft {
  const offers = (list: Engine["models"] | undefined, id: string | null) =>
    id !== null && (list ?? []).some((choice) => choice.id === id);
  return {
    ...draft,
    engineId: engine?.id ?? "",
    model: offers(engine?.models, draft.model) ? draft.model : null,
    engineMode: offers(engine?.modes, draft.engineMode) ? draft.engineMode : null,
  };
}

/** Field errors, in the user's words. An engine that is not installed is a warning, not an error. */
export function validateDraft(
  draft: AgentDraft,
  context: { agents: readonly Agent[]; engines: readonly Engine[]; editingId: string | null },
): DraftErrors {
  const errors: DraftErrors = {};
  const name = draft.name.trim();
  if (name === "") errors.name = "Give the agent a name.";
  else if ([...name].length > NAME_MAX) errors.name = `Use at most ${NAME_MAX} characters.`;
  else {
    const clash = context.agents.find(
      (a) => a.id !== context.editingId && a.name.trim().toLowerCase() === name.toLowerCase(),
    );
    if (clash) errors.name = `An agent named "${clash.name}" already exists.`;
  }

  if (draft.engineId === "") errors.engineId = "Choose an engine.";
  else if (!context.engines.some((e) => e.id === draft.engineId)) {
    errors.engineId = "This engine is no longer set up. Choose another.";
  }

  const length = [...draft.instructions.trim()].length;
  if (length > INSTRUCTIONS_MAX) {
    errors.instructions = `Use at most ${INSTRUCTIONS_MAX.toLocaleString()} characters (now ${length.toLocaleString()}).`;
  }
  return errors;
}

export function toNewAgent(draft: AgentDraft): NewAgent {
  return {
    name: draft.name.trim(),
    color: draft.color,
    engineId: draft.engineId,
    model: draft.model,
    engineMode: draft.engineMode,
    autonomy: draft.autonomy,
    instructions: draft.instructions.trim(),
  };
}

/**
 * The fields the user changed since the draft started, as a patch; null when nothing did.
 * Diffing against the start (not the agent as it is now) keeps changes made elsewhere.
 */
export function toPatch(start: AgentDraft, draft: AgentDraft): AgentPatch | null {
  const from = toNewAgent(start);
  const next = toNewAgent(draft);
  const patch: AgentPatch = {};
  if (next.name !== from.name) patch.name = next.name;
  if (next.color !== from.color) patch.color = next.color;
  if (next.engineId !== from.engineId) patch.engineId = next.engineId;
  if (next.model !== from.model) patch.model = next.model;
  if (next.engineMode !== from.engineMode) patch.engineMode = next.engineMode;
  if (next.autonomy !== from.autonomy) patch.autonomy = next.autonomy;
  if (next.instructions !== from.instructions) patch.instructions = next.instructions;
  return Object.keys(patch).length > 0 ? patch : null;
}

/** The agent as it is now, with the fields the user changed since `start` kept. */
export function rebaseDraft(start: AgentDraft, draft: AgentDraft, agent: Agent): AgentDraft {
  const fresh = draftFrom(agent);
  const keep = <K extends keyof AgentDraft>(key: K): AgentDraft[K] =>
    draft[key] !== start[key] ? draft[key] : fresh[key];
  return {
    name: keep("name"),
    color: keep("color"),
    engineId: keep("engineId"),
    model: keep("model"),
    engineMode: keep("engineMode"),
    autonomy: keep("autonomy"),
    instructions: keep("instructions"),
  };
}
