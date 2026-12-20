import { describe, expect, test } from "bun:test";
import type { Agent, Engine } from "@shared/contracts";
import { INSTRUCTIONS_MAX, NAME_MAX } from "@shared/limits";
import {
  type AgentDraft,
  draftFrom,
  engineReadiness,
  freeColor,
  modeChoices,
  newDraft,
  rebaseDraft,
  toNewAgent,
  toPatch,
  validateDraft,
  withEngine,
  withModel,
} from "./agent-form";

const NOW = 1_800_000_000_000;

function engine(id: string, patch: Partial<Engine> = {}): Engine {
  return {
    id,
    label: id,
    revision: 1,
    launch: { command: id, args: [] },
    exec: null,
    drivers: ["acp"],
    requires: id,
    installHint: `Install ${id}`,
    builtin: true,
    experimental: false,
    status: {
      installed: true,
      version: "1.0.0",
      problem: null,
      loggedIn: null,
      notice: null,
      checkedAt: NOW,
    },
    models: [
      { id: "small", name: "Small", description: null },
      { id: "large", name: "Large", description: null },
    ],
    modes: [{ id: "plan", name: "Plan", description: null }],
    driver: "acp",
    followsRules: true,
    mcp: true,
    capabilities: { acp: { followsRules: true, connections: "always" } },
    modeSupport: {},
    ...patch,
  };
}

function agent(id: string, patch: Partial<Agent> = {}): Agent {
  return {
    revision: 0,
    id,
    name: `Agent ${id}`,
    engineId: "fake",
    model: null,
    engineMode: null,
    autonomy: "ask",
    instructions: "",
    skills: [],
    color: "red",
    createdAt: NOW,
    updatedAt: NOW,
    ...patch,
  };
}

const engines = [engine("fake"), engine("other", { models: [], modes: [] })];
const draft = (patch: Partial<AgentDraft> = {}): AgentDraft => ({
  ...newDraft(engines, []),
  name: "Mira",
  ...patch,
});
const context = { engines };

test("switching away from Codex CLI resets Edit workspace to Ask first", () => {
  const current = draft({ engineId: "codex", autonomy: "workspace" });
  expect(withEngine(current, engines[0]).autonomy).toBe("ask");
  expect(validateDraft({ ...current, engineId: "fake" }, context).engineId).toContain("Codex");
});

describe("validateDraft", () => {
  test("a named agent on a set-up engine is valid", () => {
    expect(validateDraft(draft(), context)).toEqual({});
  });

  test("the name is required and capped; a clash is the core's to judge", () => {
    expect(validateDraft(draft({ name: "   " }), context).name).toBe("Give the agent a name.");
    expect(validateDraft(draft({ name: "x".repeat(NAME_MAX + 1) }), context).name).toBe(
      `Use at most ${NAME_MAX} characters.`,
    );
    // No list to check against: the core folds ASCII case only, so "ярина" and "Ярина"
    // are two names there, and only its 409 is the rule.
    expect(validateDraft(draft({ name: "ярина" }), context)).toEqual({});
  });

  test("the engine must be chosen and still set up", () => {
    expect(validateDraft(draft({ engineId: "" }), context).engineId).toBe("Choose an engine.");
    expect(validateDraft(draft({ engineId: "gone" }), context).engineId).toBe(
      "This engine is no longer set up. Choose another.",
    );
  });

  test("instructions are capped after trimming", () => {
    const long = "x".repeat(INSTRUCTIONS_MAX + 1);
    expect(validateDraft(draft({ instructions: long }), context).instructions).toContain(
      "Use at most",
    );
    expect(
      validateDraft(draft({ instructions: ` ${"x".repeat(INSTRUCTIONS_MAX)} ` }), context),
    ).toEqual({});
  });
});

describe("engine choices", () => {
  test("switching engine drops a model or mode the new engine does not offer", () => {
    const chosen = draft({ model: "large", engineMode: "plan" });
    expect(withEngine(chosen, engine("fake2"))).toMatchObject({
      engineId: "fake2",
      model: "large",
      engineMode: "plan",
    });
    expect(withEngine(chosen, engines[1])).toMatchObject({
      engineId: "other",
      model: null,
      engineMode: null,
    });
  });

  test("readiness says what is wrong with an engine", () => {
    expect(engineReadiness(undefined)).toEqual({ kind: "missing" });
    expect(engineReadiness(engine("a", { status: null }))).toEqual({ kind: "unchecked" });
    expect(
      engineReadiness(
        engine("a", {
          status: {
            installed: false,
            version: null,
            problem: null,
            loggedIn: null,
            notice: null,
            checkedAt: NOW,
          },
        }),
      ),
    ).toEqual({ kind: "not_installed", fix: "Install a" });
    expect(
      engineReadiness(
        engine("a", {
          status: {
            installed: true,
            version: "1",
            problem: "Too old",
            loggedIn: null,
            notice: null,
            checkedAt: NOW,
          },
        }),
      ),
    ).toEqual({ kind: "problem", message: "Too old" });
    expect(engineReadiness(engine("a"))).toEqual({ kind: "ready" });
  });

  test("an engine that says it is signed out is not ready, with its fix", () => {
    const status = {
      installed: true,
      version: "1",
      problem: null,
      loggedIn: false,
      notice: "Not signed in. Run `codex login`.",
      checkedAt: NOW,
    };
    expect(engineReadiness(engine("a", { status }))).toEqual({
      kind: "signed_out",
      fix: "Not signed in. Run `codex login`.",
    });
    expect(engineReadiness(engine("a", { status: { ...status, notice: null } }))).toEqual({
      kind: "signed_out",
      fix: "Install a",
    });
    expect(newDraft([engine("out", { status }), engine("fake")], []).engineId).toBe("fake");
  });

  test("a command-line engine's efforts are the ones the chosen model takes", () => {
    const effort = (id: string) => ({ id, name: id, description: null });
    const cli = engine("cli", {
      driver: "exec",
      models: [
        { id: "fast", name: "Fast", description: null },
        { id: "deep", name: "Deep", description: null },
      ],
      modes: [effort("low"), effort("medium"), effort("high")],
      modeSupport: { fast: ["low"], deep: ["low", "medium", "high"] },
    });
    expect(modeChoices(cli, "fast").map((m) => m.id)).toEqual(["low"]);
    expect(modeChoices(cli, "deep").map((m) => m.id)).toEqual(["low", "medium", "high"]);
    // No model chosen, or one the engine did not list: every effort.
    expect(modeChoices(cli, null).map((m) => m.id)).toEqual(["low", "medium", "high"]);
    // Picking a model that does not take the chosen effort drops the effort.
    const chosen = draft({ engineId: "cli", model: "deep", engineMode: "high" });
    expect(withModel(chosen, cli, "fast")).toMatchObject({ model: "fast", engineMode: null });
    expect(withModel(chosen, cli, "deep")).toMatchObject({ model: "deep", engineMode: "high" });
    expect(withEngine(draft({ model: "fast", engineMode: "high" }), cli)).toMatchObject({
      model: "fast",
      engineMode: null,
    });
  });

  test("a new agent starts on the first ready engine, in the least-used colour", () => {
    const missing = engine("missing", {
      status: {
        installed: false,
        version: null,
        problem: null,
        loggedIn: null,
        notice: null,
        checkedAt: NOW,
      },
    });
    expect(newDraft([missing, engine("fake")], []).engineId).toBe("fake");
    expect(newDraft([missing], []).engineId).toBe("missing");
    expect(newDraft([], []).engineId).toBe("");
    expect(freeColor([agent("a", { color: "red" }), agent("b", { color: "orange" })])).toBe(
      "amber",
    );
  });
});

describe("saving", () => {
  test("a new agent is trimmed", () => {
    expect(toNewAgent(draft({ name: " Mira ", instructions: " Be brief. " }))).toMatchObject({
      name: "Mira",
      instructions: "Be brief.",
    });
  });

  test("a patch holds only what changed", () => {
    const saved = agent("agt000000001", { name: "Ada", model: "small" });
    const start = draftFrom(saved);
    expect(toPatch(start, start)).toBeNull();
    expect(toPatch(start, { ...start, model: null, autonomy: "free" })).toEqual({
      model: null,
      autonomy: "free",
    });
  });

  test("a reload takes changes made elsewhere and keeps the user's own", () => {
    const saved = agent("agt000000001", { name: "Ada", model: "small" });
    const start = draftFrom(saved);
    const mine = { ...start, instructions: "Mine" };
    const elsewhere = { ...saved, name: "Renamed elsewhere", autonomy: "free" as const };
    const rebased = rebaseDraft(start, mine, elsewhere);
    expect(rebased).toEqual({ ...draftFrom(elsewhere), instructions: "Mine" });
    expect(toPatch(draftFrom(elsewhere), rebased)).toEqual({ instructions: "Mine" });
  });
});
