import {
  type Agent,
  type AgentColor,
  type AgentPatch,
  type Autonomy,
  agentColorSchema,
  type Engine,
  type NewAgent,
} from "@shared/contracts";
import { supportsWorkspaceEdits } from "@shared/engine-kind";
import { INSTRUCTIONS_MAX, NAME_MAX } from "@shared/limits";
import { changedFields } from "@/lib/changed-fields";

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
  skills: string[];
};

export type DraftField = "name" | "engineId" | "instructions";
export type DraftErrors = Partial<Record<DraftField, string>>;

const ask = { value: "ask", label: "Ask first" } as const;
const workspace = { value: "workspace", label: "Edit workspace" } as const;
const free = { value: "free", label: "Work freely" } as const;

export function autonomyChoices(engine: Engine | undefined) {
  return supportsWorkspaceEdits(engine)
    ? ([ask, workspace, free] as const)
    : ([ask, free] as const);
}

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
  | { kind: "signed_out"; fix: string }
  | { kind: "problem"; message: string };

export function engineReadiness(engine: Engine | undefined): EngineReadiness {
  if (!engine) return { kind: "missing" };
  if (engine.enabled === false)
    return {
      kind: "problem",
      message: "This engine or account is disabled. Enable it in Settings → Engines.",
    };
  if (!engine.status) return { kind: "unchecked" };
  if (!engine.status.installed) return { kind: "not_installed", fix: engine.installHint };
  if (engine.status.problem) return { kind: "problem", message: engine.status.problem };
  if (engine.status.loggedIn === false) {
    return { kind: "signed_out", fix: engine.status.notice ?? engine.installHint };
  }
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
    skills: [],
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
    skills: agent.skills,
  };
}

/**
 * Switches the engine. A model or mode the new engine does not offer goes back to the
 * engine's default, so an agent never keeps a choice that belongs to another engine.
 */
export function withEngine(draft: AgentDraft, engine: Engine | undefined): AgentDraft {
  const model = offers(engine?.models, draft.model) ? draft.model : null;
  return {
    ...draft,
    engineId: engine?.id ?? "",
    autonomy:
      draft.autonomy === "workspace" && !supportsWorkspaceEdits(engine) ? "ask" : draft.autonomy,
    model,
    engineMode:
      engine && offers(modeChoices(engine, model), draft.engineMode) ? draft.engineMode : null,
  };
}

/** The model picked, dropping an effort (or mode) that model does not take. */
export function withModel(draft: AgentDraft, engine: Engine, model: string | null): AgentDraft {
  const engineMode = offers(modeChoices(engine, model), draft.engineMode) ? draft.engineMode : null;
  return { ...draft, model, engineMode };
}

/**
 * The modes `model` accepts: on a command-line engine these are reasoning efforts, and
 * `modeSupport` lists the ones each model takes. A model it does not list, or no model,
 * takes every mode.
 */
export function modeChoices(engine: Engine, model: string | null): Engine["modes"] {
  const supported = model === null ? undefined : engine.modeSupport[model];
  return supported ? engine.modes.filter((mode) => supported.includes(mode.id)) : engine.modes;
}

const offers = (list: Engine["models"] | undefined, id: string | null) =>
  id !== null && (list ?? []).some((choice) => choice.id === id);

/**
 * Field errors, in the user's words. An engine that is not installed is a warning, not an
 * error. A name another agent has is left to the core, whose rule it is; its refusal shows
 * under the field.
 */
export function validateDraft(
  draft: AgentDraft,
  context: { engines: readonly Engine[] },
): DraftErrors {
  const errors: DraftErrors = {};
  const name = draft.name.trim();
  if (name === "") errors.name = "Give the agent a name.";
  else if ([...name].length > NAME_MAX) errors.name = `Use at most ${NAME_MAX} characters.`;

  const engine = context.engines.find((e) => e.id === draft.engineId);
  if (draft.engineId === "") errors.engineId = "Choose an engine.";
  else if (!engine) {
    errors.engineId = "This engine is no longer set up. Choose another.";
  } else if (draft.autonomy === "workspace" && !supportsWorkspaceEdits(engine)) {
    errors.engineId =
      "Edit workspace requires the Codex command line. Choose another autonomy setting.";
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
    skills: draft.skills,
  };
}

/**
 * The fields the user changed since the draft started, as a patch; null when nothing did.
 * Diffing against the start (not the agent as it is now) keeps changes made elsewhere.
 */
export function toPatch(
  start: AgentDraft,
  draft: AgentDraft,
): Omit<AgentPatch, "expectedRevision"> | null {
  const patch = changedFields(toNewAgent(draft), toNewAgent(start));
  if (JSON.stringify(start.skills) === JSON.stringify(draft.skills)) delete patch.skills;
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
    skills:
      JSON.stringify(draft.skills) === JSON.stringify(start.skills) ? fresh.skills : draft.skills,
  };
}
