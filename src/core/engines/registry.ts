import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  type CustomEngineInput,
  customEngineInputSchema,
  type Engine,
  type EngineDefinition,
  type EngineStatus,
  engineChoiceSchema,
  engineIdSchema,
} from "@shared/contracts";
import { ENGINE_DETECT_CACHE_MS } from "@shared/limits";
import { z } from "zod";
import type { Bus } from "../bus";
import { type Db, transaction } from "../db/db";
import { getSetting } from "../db/rows";
import { HttpError, json, type RouteModule, readBody, readQuery } from "../http/server";
import { resolveExecutable } from "../platform/process";
import { detectEngine } from "./detect";
import type { EngineRegistry } from "./types";

/** A built-in engine plus what detection needs and the definition does not carry. */
export interface BuiltinEngine {
  definition: EngineDefinition;
  /** Arguments that make `requires` print its version. */
  versionArgs: string[];
  /** The launch line could not be verified on the build machine. */
  experimental: boolean;
}

export const FAKE_ENGINE_ID = "fake";
export const FAKE_AGENT_PATH = join(import.meta.dir, "fake", "agent.ts");

const CUSTOM_KEY = "engines.custom";
const CHOICES_KEY = "engines.choices";

/**
 * The executable a package declares in `bin`, resolved from Vataha's own dependencies so
 * no `npx` (and no network) is involved. Returns the package name when it is not installed,
 * which detection then reports as a missing launch command.
 */
function packageBin(name: string): string {
  try {
    const manifestPath = Bun.resolveSync(`${name}/package.json`, import.meta.dir);
    const manifest = z
      .object({ bin: z.union([z.string(), z.record(z.string(), z.string())]) })
      .parse(JSON.parse(readFileSync(manifestPath, "utf8")));
    const bin = typeof manifest.bin === "string" ? manifest.bin : Object.values(manifest.bin)[0];
    return bin ? join(dirname(manifestPath), bin) : name;
  } catch {
    return name;
  }
}

/**
 * The launch lines below were each checked on the build machine with `initialize` and
 * `session/new` (gemini 0.64.0, agy 1.5.28, claude-agent-acp 0.23.1, codex-acp 0.16.0).
 * Grok Build is taken from its documentation and marked experimental.
 */
export function builtinEngines(
  env: Record<string, string | undefined> = process.env,
): BuiltinEngine[] {
  const claude = resolveExecutable("claude", env);
  const engines: BuiltinEngine[] = [
    {
      definition: {
        id: "claude-code",
        label: "Claude Code",
        // The adapter is a Node script; the Bun running the core runs it, so Node is not
        // required. It drives the user's own `claude` (their version and login) rather than
        // the CLI bundled in its SDK.
        launch: {
          command: process.execPath,
          args: [packageBin("@zed-industries/claude-agent-acp")],
          ...(claude ? { env: { CLAUDE_CODE_EXECUTABLE: claude } } : {}),
        },
        requires: "claude",
        installHint: "Install Claude Code and sign in by running `claude` once.",
        builtin: true,
      },
      versionArgs: ["--version"],
      experimental: false,
    },
    {
      definition: {
        id: "codex",
        label: "Codex",
        // The platform binary itself: the package's JS launcher runs it with spawnSync, and
        // stopping that launcher would leave the real agent running.
        launch: {
          command: packageBin(`@zed-industries/codex-acp-${process.platform}-${process.arch}`),
          args: [],
        },
        requires: "codex",
        installHint: "Install Codex (npm install -g @openai/codex) and sign in with `codex login`.",
        builtin: true,
      },
      versionArgs: ["--version"],
      experimental: false,
    },
    {
      definition: {
        id: "gemini",
        label: "Gemini CLI",
        launch: { command: "gemini", args: ["--acp"] },
        requires: "gemini",
        installHint: "Install Gemini CLI (npm install -g @google/gemini-cli) and sign in.",
        builtin: true,
      },
      versionArgs: ["--version"],
      experimental: false,
    },
    {
      definition: {
        id: "antigravity",
        label: "Antigravity",
        launch: { command: "agy", args: ["acp"] },
        requires: "agy",
        installHint: "Install the Antigravity CLI (agy) and sign in with `agy login`.",
        builtin: true,
      },
      versionArgs: ["--version"],
      experimental: false,
    },
    {
      definition: {
        id: "grok-build",
        label: "Grok Build",
        launch: { command: "grok", args: ["agent", "stdio"] },
        requires: "grok",
        installHint: "Install Grok Build: curl -fsSL https://x.ai/cli/install.sh | bash",
        builtin: true,
      },
      versionArgs: ["version"],
      experimental: true,
    },
  ];
  if (env.VATAHA_FAKE_ENGINE === "1") engines.push(fakeEngine());
  return engines;
}

/** The ACP agent in `fake/agent.ts`, for tests. */
export function fakeEngine(): BuiltinEngine {
  return {
    definition: {
      id: FAKE_ENGINE_ID,
      label: "Fake engine",
      launch: { command: process.execPath, args: [FAKE_AGENT_PATH] },
      requires: process.execPath,
      installHint: "The fake engine runs with the Bun that runs Vataha.",
      builtin: true,
    },
    versionArgs: ["--version"],
    experimental: false,
  };
}

const choicesSchema = z.record(
  z.string(),
  z.object({ models: z.array(engineChoiceSchema), modes: z.array(engineChoiceSchema) }),
);
type StoredChoices = z.infer<typeof choicesSchema>;

function readSetting<T>(db: Db, key: string, schema: z.ZodType<T>, empty: T): T {
  const value = getSetting(db, key);
  if (value === undefined) return empty;
  const parsed = schema.safeParse(value);
  if (!parsed.success) {
    throw new Error(`Setting "${key}" is invalid: ${z.prettifyError(parsed.error)}`);
  }
  return parsed.data;
}

function writeSetting(db: Db, key: string, value: unknown): void {
  db.query(
    "INSERT INTO settings (key, value) VALUES (?1, ?2) ON CONFLICT (key) DO UPDATE SET value = excluded.value",
  ).run(key, JSON.stringify(value));
}

function customDefinition(input: CustomEngineInput): EngineDefinition {
  return {
    id: input.id,
    label: input.label,
    launch: { command: input.command, args: input.args, env: input.env },
    requires: input.command,
    installHint: `Install "${input.command}" or fix the command in Settings → Engines.`,
    builtin: false,
  };
}

const sameStatus = (a: EngineStatus | undefined, b: EngineStatus) =>
  a?.installed === b.installed && a.version === b.version && a.problem === b.problem;

export interface EngineRegistryDeps {
  db: Db;
  bus: Bus;
  builtins?: BuiltinEngine[];
  detect?: typeof detectEngine;
  now?: () => number;
}

/**
 * Custom engines and remembered choices are read from settings once and written through, so
 * answering `list` and finishing a background detection never touch the database.
 */
export function createEngineRegistry(deps: EngineRegistryDeps): EngineRegistry {
  const { db, bus } = deps;
  const builtins = deps.builtins ?? builtinEngines();
  const detect = deps.detect ?? detectEngine;
  const now = deps.now ?? Date.now;
  const statuses = new Map<string, EngineStatus>();
  const inFlight = new Map<string, Promise<void>>();
  let customs = readSetting(db, CUSTOM_KEY, z.array(customEngineInputSchema), []);
  let choices: StoredChoices = readSetting(db, CHOICES_KEY, choicesSchema, {});

  const entries = (): BuiltinEngine[] => [
    ...builtins,
    ...customs.map((input) => ({
      definition: customDefinition(input),
      versionArgs: ["--version"],
      experimental: false,
    })),
  ];
  const entryById = (id: string) => entries().find((e) => e.definition.id === id);

  function toEngine(entry: BuiltinEngine): Engine {
    const id = entry.definition.id;
    return {
      ...entry.definition,
      experimental: entry.experimental,
      status: statuses.get(id) ?? null,
      models: choices[id]?.models ?? [],
      modes: choices[id]?.modes ?? [],
    };
  }

  function detectOne(entry: BuiltinEngine): Promise<void> {
    const id = entry.definition.id;
    const running = inFlight.get(id);
    if (running) return running;
    const run = detect(entry.definition, entry.versionArgs, { now })
      .then((status) => {
        const changed = !sameStatus(statuses.get(id), status);
        statuses.set(id, status);
        // A custom engine removed while detection ran must not reappear.
        const current = entryById(id);
        if (changed && current) bus.emit("engine.updated", { engine: toEngine(current) });
      })
      .catch((error: unknown) => {
        console.error(`[engines] detecting "${id}" failed:`, error);
      })
      .finally(() => inFlight.delete(id));
    inFlight.set(id, run);
    return run;
  }

  function refreshStale(list: BuiltinEngine[]): void {
    for (const entry of list) {
      const status = statuses.get(entry.definition.id);
      if (!status || now() - status.checkedAt >= ENGINE_DETECT_CACHE_MS) void detectOne(entry);
    }
  }

  return {
    list() {
      const list = entries();
      refreshStale(list);
      return list.map(toEngine);
    },

    get(engineId) {
      const entry = entryById(engineId);
      if (!entry) return null;
      refreshStale([entry]);
      return toEngine(entry);
    },

    async refresh(engineId) {
      const list = entries().filter((e) => !engineId || e.definition.id === engineId);
      if (engineId && list.length === 0) throw new HttpError(404, `Unknown engine "${engineId}"`);
      await Promise.all(list.map((entry) => detectOne(entry)));
      return list.map(toEngine);
    },

    addCustom(input) {
      // FAKE_ENGINE_ID is reserved even when the fake engine is off.
      if (input.id === FAKE_ENGINE_ID || entryById(input.id)) {
        throw new HttpError(409, `An engine with the id "${input.id}" already exists`);
      }
      writeSetting(db, CUSTOM_KEY, [...customs, input]);
      customs = [...customs, input];
      const entry = entryById(input.id);
      if (!entry) throw new Error(`Custom engine "${input.id}" was not stored`);
      const engine = toEngine(entry);
      bus.emit("engine.updated", { engine });
      void detectOne(entry);
      return engine;
    },

    removeCustom(engineId) {
      if (builtins.some((e) => e.definition.id === engineId)) {
        throw new HttpError(400, `"${engineId}" is a built-in engine and cannot be removed`);
      }
      if (!customs.some((c) => c.id === engineId)) {
        throw new HttpError(404, `No custom engine "${engineId}"`);
      }
      const remaining = customs.filter((c) => c.id !== engineId);
      const { [engineId]: _forgotten, ...kept } = choices;
      transaction(db, () => {
        writeSetting(db, CUSTOM_KEY, remaining);
        writeSetting(db, CHOICES_KEY, kept);
      });
      customs = remaining;
      choices = kept;
      statuses.delete(engineId);
      bus.emit("engine.removed", { engineId });
    },

    rememberChoices(engineId, reported) {
      const next = { models: reported.models, modes: reported.modes };
      if (JSON.stringify(choices[engineId]) === JSON.stringify(next)) return;
      const updated = { ...choices, [engineId]: next };
      writeSetting(db, CHOICES_KEY, updated);
      choices = updated;
      const entry = entryById(engineId);
      if (entry) bus.emit("engine.updated", { engine: toEngine(entry) });
    },
  };
}

const refreshQuerySchema = z.object({ engineId: engineIdSchema.optional() });

/** `GET /api/engines`, `POST /api/engines/refresh[?engineId=]`, `POST/DELETE /api/engines/custom…`. */
export function engineRoutes(deps: { engines: EngineRegistry }): RouteModule {
  return [
    { method: "GET", path: "/api/engines", handler: () => json(deps.engines.list()) },
    {
      method: "POST",
      path: "/api/engines/refresh",
      // Detection runs each engine's version command.
      waits: true,
      async handler({ url }) {
        const { engineId } = readQuery(url, refreshQuerySchema);
        await deps.engines.refresh(engineId);
        return json(deps.engines.list());
      },
    },
    {
      method: "POST",
      path: "/api/engines/custom",
      async handler({ req }) {
        const input = await readBody(req, customEngineInputSchema);
        return json(deps.engines.addCustom(input), 201);
      },
    },
    {
      method: "DELETE",
      path: "/api/engines/custom/:id",
      handler({ params }) {
        deps.engines.removeCustom(params.id ?? "");
        return new Response(null, { status: 204 });
      },
    },
  ];
}
