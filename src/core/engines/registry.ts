// Adapted from agetor (MIT). See THIRD_PARTY_NOTICES.md.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  type CustomEngineInput,
  customEngineInputSchema,
  type DriverCapabilities,
  type Engine,
  type EngineDefinition,
  type EngineDriver,
  type EngineStatus,
  type ExecAdapterId,
  engineChoiceSchema,
  engineDriverInputSchema,
  engineDriverSchema,
  engineIdSchema,
  storedCustomEngineSchema,
} from "@shared/contracts";
import { ENGINE_DETECT_CACHE_MS } from "@shared/limits";
import { z } from "zod";
import type { Bus } from "../bus";
import { type Db, transaction } from "../db/db";
import { getSetting } from "../db/rows";
import { HttpError, json, type RouteModule, readBody, readQuery } from "../http/server";
import { resolveExecutable } from "../platform/process";
import {
  type CatalogModel,
  EFFORT_CHOICES,
  EXEC_CATALOGS,
  execReadiness,
  mergeModels,
} from "./catalog";
import { CLAUDE_CODE_CLIENT_APP, claudeCodeLaunch, claudeCodeStatus } from "./claude-code";
import { detectEngine } from "./detect";
import { EXEC_ADAPTERS } from "./exec/adapters";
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
export const FAKE_CLI_PATH = join(import.meta.dir, "exec", "fake-cli.ts");

const CUSTOM_KEY = "engines.custom";
const CHOICES_KEY = "engines.choices";
const DRIVERS_KEY = "engines.drivers";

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
 * claude-agent-acp passes `_meta.claudeCode.options` (on `session/new` and `session/load`) on to
 * the Claude Agent SDK: `tools: []` becomes `--tools=` (no built-in tools;
 * `_meta.disableBuiltInTools` is the older shorthand for it) and `strictMcpConfig` becomes
 * `--strict-mcp-config` (no MCP servers from the user's settings or `.mcp.json`), for whichever
 * Claude Code runs, the user's or the adapter's own. Checked in the installed 0.117.0 (its v1
 * and v2 agents) and its Claude Agent SDK 0.3.341.
 */
const CLAUDE_TOOLS_OFF = { claudeCode: { options: { tools: [], strictMcpConfig: true } } };

/**
 * The launch lines below were each checked on the build machine with `initialize` and
 * `session/new` (gemini 0.64.0, agy 1.5.28, claude-agent-acp 0.117.0, codex-acp 0.16.0).
 * Grok Build is taken from its documentation and marked experimental.
 */
/**
 * What `driver` does with project rules and connections. The agent protocol decides rules
 * before autonomy on every request and takes Vataha's MCP servers; a command line never asks,
 * and its adapter says which agents get connections.
 */
function capabilitiesOf(definition: EngineDefinition, driver: EngineDriver): DriverCapabilities {
  if (driver === "exec" && definition.exec) {
    return { followsRules: false, connections: EXEC_ADAPTERS[definition.exec.adapter].connections };
  }
  return { followsRules: true, connections: "always" };
}

export function builtinEngines(
  env: Record<string, string | undefined> = process.env,
): BuiltinEngine[] {
  if (env.VATAHA_FAKE_ENGINE === "1") {
    return [fakeEngine(), ...EXEC_ADAPTER_IDS.map(fakeExecEngine), fakeTwoDriverEngine()];
  }
  const claude = resolveExecutable("claude", env);
  const engines: BuiltinEngine[] = [
    {
      definition: {
        id: "claude-code",
        label: "Claude Code",
        // The adapter is a Node script; the Bun running the core runs it, so Node is not
        // required. It drives the user's own `claude` (their version and login) rather than
        // the CLI bundled in its SDK, when that one is new enough (claude-code.ts).
        launch: {
          command: process.execPath,
          args: [packageBin("@agentclientprotocol/claude-agent-acp")],
          env: {
            CLAUDE_AGENT_SDK_CLIENT_APP: CLAUDE_CODE_CLIENT_APP,
            ...(claude ? { CLAUDE_CODE_EXECUTABLE: claude } : {}),
          },
        },
        exec: null,
        drivers: ["acp"],
        requires: "claude",
        installHint:
          "Install Claude Code (`npm install -g @anthropic-ai/claude-code`) and sign in by running `claude` once.",
        builtin: true,
        toolsOff: CLAUDE_TOOLS_OFF,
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
        exec: { command: "codex", args: [], adapter: "codex" },
        drivers: ["exec", "acp"],
        requires: "codex",
        installHint: `Install Codex (\`${EXEC_CATALOGS.codex.installHint}\`) and sign in with \`codex login\`.`,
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
        exec: { command: "gemini", args: [], adapter: "gemini" },
        drivers: ["exec", "acp"],
        requires: "gemini",
        installHint: `Install Gemini CLI (\`${EXEC_CATALOGS.gemini.installHint}\`) and run \`gemini\` once to sign in.`,
        builtin: true,
      },
      versionArgs: ["--version"],
      experimental: false,
    },
    {
      definition: {
        id: "cursor",
        label: "Cursor",
        // No ACP launch line was verified for cursor-agent; the command line is its driver.
        launch: { command: "cursor-agent", args: [] },
        exec: { command: "cursor-agent", args: [], adapter: "cursor" },
        drivers: ["exec"],
        requires: "cursor-agent",
        installHint: `Install the Cursor CLI (\`${EXEC_CATALOGS.cursor.installHint}\`) and sign in with \`cursor-agent login\`.`,
        builtin: true,
      },
      versionArgs: ["--version"],
      // Taken from agetor's driver; not run on the build machine (cursor-agent missing there).
      experimental: true,
    },
    {
      definition: {
        id: "antigravity",
        label: "Antigravity",
        launch: { command: "agy", args: ["acp"] },
        exec: { command: "agy", args: [], adapter: "antigravity" },
        drivers: ["acp", "exec"],
        requires: "agy",
        installHint: `Install the Antigravity CLI (\`${EXEC_CATALOGS.antigravity.installHint}\`) and sign in with \`agy login\`.`,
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
        exec: null,
        drivers: ["acp"],
        requires: "grok",
        installHint: "Install Grok Build with `curl -fsSL https://x.ai/cli/install.sh | bash`.",
        builtin: true,
      },
      versionArgs: ["version"],
      experimental: true,
    },
  ];
  return engines;
}

const EXEC_ADAPTER_IDS: ExecAdapterId[] = ["codex", "gemini", "cursor", "antigravity"];

/** The ACP agent in `fake/agent.ts`, for tests. */
export function fakeEngine(): BuiltinEngine {
  return {
    definition: {
      id: FAKE_ENGINE_ID,
      label: "Fake engine",
      launch: { command: process.execPath, args: [FAKE_AGENT_PATH] },
      exec: null,
      drivers: ["acp"],
      requires: process.execPath,
      installHint: "The fake engine runs with the Bun that runs Vataha.",
      builtin: true,
      toolsOff: { fakeEngine: { toolsOff: true } },
    },
    versionArgs: ["--version"],
    experimental: false,
  };
}

/** A command-line engine replaying `adapter`'s output format from `exec/fake-cli.ts`, for tests. */
export function fakeExecEngine(adapter: ExecAdapterId): BuiltinEngine {
  return {
    definition: {
      id: `fake-${adapter}`,
      label: `Fake ${adapter}`,
      launch: { command: process.execPath, args: [FAKE_CLI_PATH] },
      exec: {
        command: process.execPath,
        args: [FAKE_CLI_PATH],
        env: { VATAHA_FAKE_CLI: adapter },
        adapter,
      },
      drivers: ["exec"],
      requires: process.execPath,
      installHint: "The fake engine runs with the Bun that runs Vataha.",
      builtin: true,
    },
    versionArgs: ["--version"],
    experimental: false,
  };
}

/** Both drivers, the command line first: lets specs switch a driver without a real engine. */
export function fakeTwoDriverEngine(): BuiltinEngine {
  const exec = fakeExecEngine("codex");
  return {
    ...exec,
    definition: {
      ...exec.definition,
      id: "fake-two-drivers",
      label: "Fake two drivers",
      launch: { command: process.execPath, args: [FAKE_AGENT_PATH] },
      drivers: ["exec", "acp"],
    },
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
    exec: null,
    drivers: ["acp"],
    requires: input.command,
    installHint: `Install "${input.command}" or fix the command in Settings → Engines.`,
    builtin: false,
  };
}

/** Fake mode accepts aliases of the known ACP fixture, never arbitrary commands or env. */
function isFakeCustom(input: CustomEngineInput): boolean {
  return (
    input.command === process.execPath &&
    input.args.length === 1 &&
    input.args[0] === FAKE_AGENT_PATH &&
    Object.keys(input.env).length === 0
  );
}

const sameStatus = (a: EngineStatus | undefined, b: EngineStatus) =>
  a?.installed === b.installed &&
  a.version === b.version &&
  a.problem === b.problem &&
  a.loggedIn === b.loggedIn &&
  a.notice === b.notice;

const driversSchema = z.record(z.string(), engineDriverSchema);

/** The definition detection checks: the exec command line when that is the driver in use. */
function detectedDefinition(definition: EngineDefinition, driver: EngineDriver): EngineDefinition {
  return driver === "exec" && definition.exec
    ? { ...definition, launch: definition.exec }
    : definition;
}

export interface EngineRegistryDeps {
  db: Db;
  bus: Bus;
  builtins?: BuiltinEngine[];
  detect?: typeof detectEngine;
  /** Sign-in check and model discovery of command-line engines. */
  readiness?: typeof execReadiness;
  now?: () => number;
}

/**
 * Custom engines and remembered choices are read from settings once and written through, so
 * answering `list` and finishing a background detection never touch the database.
 */
export function createEngineRegistry(deps: EngineRegistryDeps): EngineRegistry {
  const { db, bus } = deps;
  const fakeOnly = process.env.VATAHA_FAKE_ENGINE === "1";
  // Fake mode wins over injected definitions and saved configuration alike.
  const builtins = fakeOnly ? builtinEngines() : (deps.builtins ?? builtinEngines());
  const detect = deps.detect ?? detectEngine;
  const readiness = deps.readiness ?? execReadiness;
  const now = deps.now ?? Date.now;
  const statuses = new Map<string, EngineStatus>();
  /** Models a command-line engine's account offers, from its last detection. */
  const discovered = new Map<string, CatalogModel[]>();
  const inFlight = new Map<string, Promise<void>>();
  let customs = readSetting(db, CUSTOM_KEY, z.array(storedCustomEngineSchema), []);
  let choices: StoredChoices = readSetting(db, CHOICES_KEY, choicesSchema, {});
  let drivers = readSetting(db, DRIVERS_KEY, driversSchema, {});

  /** The driver in use: the stored choice when the engine has it, else its default. */
  const driverOf = (definition: EngineDefinition): EngineDriver => {
    const chosen = drivers[definition.id];
    return chosen && definition.drivers.includes(chosen)
      ? chosen
      : (definition.drivers[0] ?? "acp");
  };

  const entries = (): BuiltinEngine[] => [
    ...builtins,
    ...customs
      .filter((input) => !fakeOnly || isFakeCustom(input))
      .map((input) => ({
        definition: customDefinition(input),
        versionArgs: ["--version"],
        experimental: false,
      })),
  ];
  const entryById = (id: string) => entries().find((e) => e.definition.id === id);

  /** The engine as its `driver` sees it; detection reports only on the driver in use. */
  function toEngine(entry: BuiltinEngine, driver = driverOf(entry.definition)): Engine {
    const capabilities = Object.fromEntries(
      entry.definition.drivers.map((d) => [d, capabilitiesOf(entry.definition, d)]),
    );
    const id = entry.definition.id;
    const base = {
      ...entry.definition,
      experimental: entry.experimental,
      status: driver === driverOf(entry.definition) ? (statuses.get(id) ?? null) : null,
    };
    const exec = entry.definition.exec;
    if (driver === "exec" && exec) {
      const models = mergeModels(EXEC_CATALOGS[exec.adapter].models, discovered.get(id) ?? []);
      const efforts = new Set(models.flatMap((m) => m.efforts));
      return {
        ...base,
        driver: "exec",
        models: models.map((m) => ({ id: m.id, name: m.name, description: m.description })),
        modes: EFFORT_CHOICES.filter((choice) => efforts.has(choice.id)),
        modeSupport: Object.fromEntries(models.map((m) => [m.id, m.efforts])),
        followsRules: false,
        mcp: EXEC_ADAPTERS[exec.adapter].prepareMcp !== undefined,
        capabilities,
      };
    }
    return {
      ...base,
      launch: claudeCodeLaunch(base.launch, base.status?.version ?? null),
      driver: "acp",
      models: choices[id]?.models ?? [],
      modes: choices[id]?.modes ?? [],
      modeSupport: {},
      // Rules are decided before autonomy on every request the engine sends.
      followsRules: true,
      mcp: true,
      capabilities,
    };
  }

  function detectOne(entry: BuiltinEngine): Promise<void> {
    const id = entry.definition.id;
    const running = inFlight.get(id);
    if (running) return running;
    const driver = driverOf(entry.definition);
    const run = detect(detectedDefinition(entry.definition, driver), entry.versionArgs, { now })
      .then((status) =>
        driver === "exec"
          ? readiness(entry.definition, status)
          : { status: claudeCodeStatus(entry.definition, status), discovered: [] },
      )
      .then(({ status, discovered: models }) => {
        // The driver changed while detection ran; the newer run reports.
        if (driverOf(entry.definition) !== driver) return;
        const changed =
          !sameStatus(statuses.get(id), status) ||
          JSON.stringify(discovered.get(id) ?? []) !== JSON.stringify(models);
        statuses.set(id, status);
        discovered.set(id, models);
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
      return list.map((entry) => toEngine(entry));
    },

    get(engineId, driver) {
      const entry = entryById(engineId);
      if (!entry) return null;
      refreshStale([entry]);
      return driver && entry.definition.drivers.includes(driver)
        ? toEngine(entry, driver)
        : toEngine(entry);
    },

    async refresh(engineId) {
      const list = entries().filter((e) => !engineId || e.definition.id === engineId);
      if (engineId && list.length === 0) throw new HttpError(404, `Unknown engine "${engineId}"`);
      await Promise.all(list.map((entry) => detectOne(entry)));
      return list.map((entry) => toEngine(entry));
    },

    addCustom(input) {
      if (fakeOnly && !isFakeCustom(input)) {
        throw new HttpError(409, "Fake-engine mode only accepts the bundled fake engine command.");
      }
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
      discovered.delete(engineId);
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

    setDriver(engineId, driver) {
      const entry = entryById(engineId);
      if (!entry) throw new HttpError(404, `Unknown engine "${engineId}"`);
      if (!entry.definition.drivers.includes(driver)) {
        throw new HttpError(400, `${entry.definition.label} has no ${driver} driver`);
      }
      if (driverOf(entry.definition) !== driver) {
        const updated = { ...drivers, [engineId]: driver };
        writeSetting(db, DRIVERS_KEY, updated);
        drivers = updated;
        // Detection checks the launch line of the driver in use.
        statuses.delete(engineId);
        discovered.delete(engineId);
        void detectOne(entry);
      }
      const engine = toEngine(entry);
      bus.emit("engine.updated", { engine });
      return engine;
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

/**
 * `GET /api/engines`, `POST /api/engines/refresh[?engineId=]`, `PUT /api/engines/:id/driver`,
 * `POST/DELETE /api/engines/custom…`.
 */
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
      method: "PUT",
      path: "/api/engines/:id/driver",
      async handler({ req, params }) {
        const { driver } = await readBody(req, engineDriverInputSchema);
        return json(deps.engines.setDriver(params.id ?? "", driver));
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
