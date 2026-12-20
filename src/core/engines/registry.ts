// Adapted from agetor (MIT). See THIRD_PARTY_NOTICES.md.
import { mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { AdapterProgress } from "@shared/adapter-install";
import {
  type CustomEngineInput,
  customEngineInputSchema,
  type DriverCapabilities,
  disabledEnginesSchema,
  type Engine,
  type EngineDefinition,
  type EngineDriver,
  type EngineStatus,
  type ExecAdapterId,
  engineAccountPatchSchema,
  engineAccountSchema,
  engineChoiceSchema,
  engineDriverInputSchema,
  engineDriverSchema,
  engineEnabledInputSchema,
  engineIdSchema,
  newEngineAccountSchema,
  storedCustomEngineSchema,
} from "@shared/contracts";
import { newId } from "@shared/ids";
import { ENGINE_DETECT_CACHE_MS } from "@shared/limits";
import { type EngineQuota, engineQuotaSchema } from "@shared/quota";
import { revisionInputSchema } from "@shared/revision";
import { z } from "zod";
import type { Bus } from "../bus";
import { type Db, transaction } from "../db/db";
import { requireRevision } from "../db/revision";
import { getSetting } from "../db/rows";
import { HttpError, json, type RouteModule, readBody, readQuery } from "../http/server";
import { embeddedScriptArgs } from "../platform/embedded-scripts";
import { resolveExecutable } from "../platform/process";
import { accountEntry, engineSetup, validateAccountDirectory } from "./accounts";
import type { EngineChoices } from "./acp-session";
import { adapterLaunch, adapterPlan, adapterReady, installAdapter } from "./adapter-install";
import {
  type CatalogModel,
  EFFORT_CHOICES,
  EXEC_CATALOGS,
  execReadiness,
  mergeModels,
} from "./catalog";
import { CLAUDE_CODE_CLIENT_APP, claudeCodeLaunch, claudeCodeStatus } from "./claude-code";
import { detectEngine, messageOf } from "./detect";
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
      launch: { command: process.execPath, args: embeddedScriptArgs("fake-engine") },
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
      launch: { command: process.execPath, args: embeddedScriptArgs("fake-cli") },
      exec: {
        command: process.execPath,
        args: embeddedScriptArgs("fake-cli"),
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
      launch: { command: process.execPath, args: embeddedScriptArgs("fake-engine") },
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
  dataDir?: string;
  discoverChoices?: (engine: Engine) => Promise<EngineChoices>;
  builtins?: BuiltinEngine[];
  detect?: typeof detectEngine;
  /** Sign-in check and model discovery of command-line engines. */
  readiness?: typeof execReadiness;
  now?: () => number;
}

/**
 * Account configuration and driver choices have revisions; runtime status does not change them.
 */
export function createEngineRegistry(deps: EngineRegistryDeps): EngineRegistry {
  const { db, bus } = deps;
  const fakeOnly = process.env.VATAHA_FAKE_ENGINE === "1";
  // Fake mode replaces injected commands; an explicitly empty registry stays empty.
  const builtins =
    fakeOnly && deps.builtins?.length !== 0
      ? builtinEngines()
      : (deps.builtins ?? builtinEngines());
  const detect = deps.detect ?? detectEngine;
  const readiness = deps.readiness ?? execReadiness;
  const now = deps.now ?? Date.now;
  let disabled = readSetting(db, "engines.disabled", disabledEnginesSchema, []);
  const quotas = new Map<string, EngineQuota>();
  const statuses = new Map<string, EngineStatus>();
  /** Models a command-line engine's account offers, from its last detection. */
  const discovered = new Map<string, CatalogModel[]>();
  const inFlight = new Map<string, Promise<void>>();
  const pending = new Set<Promise<void>>();
  let disposed = false;
  const downloads = new Map<string, AdapterProgress>();
  const installing = new Map<string, Promise<void>>();
  const downloadAbort = new AbortController();
  function planFor(definition: EngineDefinition, driver: EngineDriver) {
    return driver === "acp" && deps.dataDir
      ? adapterPlan(definition.account?.engineId ?? definition.id)
      : undefined;
  }
  function withAdapter(definition: EngineDefinition, driver: EngineDriver): EngineDefinition {
    const plan = planFor(definition, driver);
    if (!plan || !deps.dataDir) return definition;
    const launch = adapterLaunch(deps.dataDir, plan);
    return {
      ...definition,
      launch: { ...definition.launch, ...launch, env: { ...definition.launch.env, ...launch.env } },
    };
  }
  function adapterStatus(
    definition: EngineDefinition,
    driver: EngineDriver,
  ): AdapterProgress | undefined {
    const plan = planFor(definition, driver);
    if (!plan || !deps.dataDir) return undefined;
    if (adapterReady(deps.dataDir, plan))
      return { state: "ready", message: "Adapter downloaded", receivedBytes: 0, totalBytes: null };
    return (
      downloads.get(plan.name) ?? {
        state: "missing",
        message: `${definition.label} adapter not downloaded yet (≈${plan.approximateMB} MB)`,
        receivedBytes: 0,
        totalBytes: null,
      }
    );
  }
  function publishAdapter(): void {
    if (disposed) return;
    for (const entry of entries()) {
      if (planFor(entry.definition, driverOf(entry.definition)))
        bus.emit("engine.updated", { engine: toEngine(entry) });
    }
  }
  const discovery = new Map<string, NonNullable<Engine["modelDiscovery"]>>();
  let customs = readSetting(db, CUSTOM_KEY, z.array(storedCustomEngineSchema), []);
  let choices: StoredChoices = readSetting(db, CHOICES_KEY, choicesSchema, {});
  let drivers = readSetting(db, DRIVERS_KEY, driversSchema, {});
  const readAccounts = () =>
    z
      .array(engineAccountSchema.extend({ id: engineIdSchema }))
      .parse(
        db
          .query("SELECT id, engine_id AS engineId, name, command, directory FROM engine_accounts")
          .all(),
      );
  let accounts = readAccounts();
  const revisionOf = (id: string) =>
    db
      .query<{ revision: number }, [string]>(
        "SELECT revision FROM engine_revisions WHERE engine_id = ?",
      )
      .get(id)?.revision ?? 1;
  // Called inside the same transaction as the configuration write.
  function advanceRevision(id: string, expected: number): void {
    requireRevision(revisionOf(id), expected);
    db.query(
      "INSERT INTO engine_revisions (engine_id, revision) VALUES (?1, 2) ON CONFLICT (engine_id) DO UPDATE SET revision = revision + 1",
    ).run(id);
  }

  function validateAccount(engineId: string): void {
    if (disabled.includes(engineId))
      throw new HttpError(
        409,
        "This engine or account is disabled. Enable it in Settings → Engines before starting another turn.",
      );
    const account = accounts.find((entry) => entry.id === engineId);
    if (account) {
      validateAccountDirectory(
        account,
        accounts.filter((entry) => entry.id !== engineId).map((entry) => entry.directory),
      );
    }
  }

  /** The driver in use: the stored choice when the engine has it, else its default. */
  const driverOf = (definition: EngineDefinition): EngineDriver => {
    const chosen = drivers[definition.id];
    return chosen && definition.drivers.includes(chosen)
      ? chosen
      : (definition.drivers[0] ?? "acp");
  };

  const baseEntries = (): BuiltinEngine[] => [
    ...builtins,
    ...customs
      .filter((input) => !fakeOnly || isFakeCustom(input))
      .map((input) => ({
        definition: customDefinition(input),
        versionArgs: ["--version"],
        experimental: false,
      })),
  ];
  const entries = (): BuiltinEngine[] => {
    const bases = baseEntries();
    return [
      ...bases,
      ...accounts.flatMap(({ id, ...account }) => {
        const base = bases.find((entry) => entry.definition.id === account.engineId);
        if (!base || (fakeOnly && account.command !== null)) return [];
        return [accountEntry(base, id, account)];
      }),
    ];
  };
  const entryById = (id: string) => entries().find((e) => e.definition.id === id);

  /** The engine as its `driver` sees it; detection reports only on the driver in use. */
  function toEngine(entry: BuiltinEngine, driver = driverOf(entry.definition)): Engine {
    const capabilities = Object.fromEntries(
      entry.definition.drivers.map((d) => [d, capabilitiesOf(entry.definition, d)]),
    );
    const id = entry.definition.id;
    const adapter = adapterStatus(entry.definition, driver);
    const base = {
      ...withAdapter(entry.definition, driver),
      ...(adapter ? { adapter } : {}),
      revision: revisionOf(id),
      enabled: !disabled.includes(id),
      ...(quotas.has(id) ? { quota: quotas.get(id) } : {}),
      setup: engineSetup(entry.definition),
      modelDiscovery: discovery.get(id) ?? {
        source:
          driver === "exec"
            ? ("curated" as const)
            : choices[id]?.models.length
              ? ("reported" as const)
              : ("unknown" as const),
        checkedAt: null,
        problem: null,
      },
      experimental: entry.experimental,
      status:
        adapter && adapter.state !== "ready"
          ? {
              installed: false,
              version: null,
              loggedIn: null,
              notice: null,
              checkedAt: now(),
              problem: adapter.message,
            }
          : driver === driverOf(entry.definition)
            ? (statuses.get(id) ?? null)
            : null,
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

  function saveChoices(id: string, reported: EngineChoices): void {
    if (reported.quota && reported.quota.checkedAt >= (quotas.get(id)?.checkedAt ?? 0))
      quotas.set(id, reported.quota);
    const updated = { ...choices, [id]: { models: reported.models, modes: reported.modes } };
    writeSetting(db, CHOICES_KEY, updated);
    choices = updated;
    discovery.set(id, {
      source: reported.models.length ? "reported" : "unknown",
      checkedAt: now(),
      problem: null,
    });
  }

  function invalidate(id: string): void {
    quotas.delete(id);
    statuses.delete(id);
    discovered.delete(id);
    discovery.delete(id);
    inFlight.delete(id);
    const { [id]: _forgotten, ...kept } = choices;
    choices = kept;
    writeSetting(db, CHOICES_KEY, choices);
  }

  function detectOne(entry: BuiltinEngine, modelsRequested = false): Promise<void> {
    if (disposed || disabled.includes(entry.definition.id)) return Promise.resolve();
    const id = entry.definition.id;
    const running = inFlight.get(id);
    if (running)
      return modelsRequested
        ? running.then(() => {
            const current = entryById(id);
            return current ? detectOne(current, true) : undefined;
          })
        : running;
    const driver = driverOf(entry.definition);
    const revision = revisionOf(id);
    const isCurrent = () => !disposed && entryById(id) !== undefined && revisionOf(id) === revision;
    const run = Promise.resolve()
      .then(() => {
        validateAccount(id);
        const adapter = adapterStatus(entry.definition, driver);
        if (adapter && adapter.state !== "ready")
          return {
            installed: false,
            version: null,
            loggedIn: null,
            notice: null,
            checkedAt: now(),
            problem: adapter.message,
          };
        return detect(
          detectedDefinition(withAdapter(entry.definition, driver), driver),
          entry.versionArgs,
          { now, driver },
        );
      })
      .then((status) => {
        validateAccount(id);
        return driver === "exec"
          ? readiness(entry.definition, status)
          : {
              status: claudeCodeStatus(entry.definition, status),
              discovered: [],
              quota: undefined,
            };
      })
      .then(async ({ status, discovered: models, quota }) => {
        if (!isCurrent()) return;
        const previousQuota = quotas.get(id);
        if (driver === "exec") {
          if (quota) quotas.set(id, quota);
          else quotas.delete(id);
        }
        const previousProblem = discovery.get(id)?.problem;
        const statusChanged = !sameStatus(statuses.get(id), status);
        const changed =
          statusChanged || JSON.stringify(discovered.get(id) ?? []) !== JSON.stringify(models);
        statuses.set(id, status);
        if (models !== null) discovered.set(id, models);
        if (driver === "exec") {
          discovery.set(id, {
            source: discovered.get(id)?.length ? "reported" : "curated",
            checkedAt: now(),
            problem:
              models === null
                ? "Models could not be refreshed. Check sign-in and try again."
                : null,
          });
        } else if (
          (statusChanged || modelsRequested) &&
          status.installed &&
          !status.problem &&
          status.loggedIn !== false &&
          deps.discoverChoices
        ) {
          try {
            validateAccount(id);
            const reported = await deps.discoverChoices(toEngine(entry));
            if (!isCurrent()) return;
            saveChoices(id, reported);
          } catch {
            if (!isCurrent()) return;
            discovery.set(id, {
              source: choices[id]?.models.length ? "reported" : "unknown",
              checkedAt: now(),
              // An engine's raw stderr can contain authentication details.
              problem: "Models could not be refreshed. Check sign-in and try again.",
            });
          }
        }
        // A custom engine removed while detection ran must not reappear.
        const current = entryById(id);
        const discoveryChanged = previousProblem !== discovery.get(id)?.problem;
        if (
          (changed || modelsRequested || discoveryChanged || previousQuota !== quotas.get(id)) &&
          current
        )
          bus.emit("engine.updated", { engine: toEngine(current) });
      })
      .catch((error: unknown) => {
        if (!isCurrent()) return;
        console.error(`[engines] detecting "${id}" failed:`, error);
        statuses.set(id, {
          installed: false,
          version: null,
          loggedIn: null,
          notice: null,
          checkedAt: now(),
          problem: `Could not check the engine. Try again. ${messageOf(error)}`,
        });
        bus.emit("engine.updated", { engine: toEngine(entry) });
      })
      .finally(() => {
        pending.delete(run);
        if (inFlight.get(id) === run) inFlight.delete(id);
      });
    inFlight.set(id, run);
    pending.add(run);
    return run;
  }

  function refreshStale(list: BuiltinEngine[]): void {
    for (const entry of list) {
      const status = statuses.get(entry.definition.id);
      if (!status || now() - status.checkedAt >= ENGINE_DETECT_CACHE_MS) void detectOne(entry);
    }
  }

  return {
    validateAccount,
    rememberQuota(id, quota, expectedRevision) {
      const entry = entryById(id);
      if (
        !entry ||
        revisionOf(id) !== expectedRevision ||
        quota.checkedAt < (quotas.get(id)?.checkedAt ?? 0)
      )
        return;
      quotas.set(id, engineQuotaSchema.parse(quota));
      bus.emit("engine.updated", { engine: toEngine(entry) });
    },
    setEnabled(id, enabled, expectedRevision) {
      const entry = entryById(id);
      if (!entry) throw new HttpError(404, "Engine not found.");
      const next = enabled
        ? disabled.filter((value) => value !== id)
        : [...new Set([...disabled, id])];
      transaction(db, () => {
        advanceRevision(id, expectedRevision);
        writeSetting(db, "engines.disabled", next);
      });
      disabled = next;
      const engine = toEngine(entry);
      bus.emit("engine.updated", { engine });
      return engine;
    },
    downloadAdapter(id) {
      const entry = entryById(id);
      if (!entry) throw new HttpError(404, "Engine not found");
      const plan = planFor(entry.definition, driverOf(entry.definition));
      const dataDir = deps.dataDir;
      if (!plan || !dataDir)
        throw new HttpError(400, "This engine does not need an adapter download.");
      if (!installing.has(plan.name)) {
        const run = installAdapter(
          dataDir,
          plan,
          (progress) => {
            downloads.set(plan.name, progress);
            publishAdapter();
          },
          downloadAbort.signal,
        )
          .then(async () => {
            downloads.delete(plan.name);
            const affected = entries().filter(
              (entry) => planFor(entry.definition, driverOf(entry.definition))?.name === plan.name,
            );
            // Keep model discovery timestamps: resetting them would make the UI reject
            // these live frames as older than the status it already holds.
            await Promise.all(affected.map((entry) => detectOne(entry)));
            publishAdapter();
          })
          .catch((error: unknown) => {
            downloads.set(plan.name, {
              state: "error",
              message: `Could not download the adapter. Check your connection and retry. ${messageOf(error)}`,
              receivedBytes: 0,
              totalBytes: null,
            });
            publishAdapter();
          })
          .finally(() => {
            installing.delete(plan.name);
          });
        installing.set(plan.name, run);
      }
      return toEngine(entry);
    },
    async dispose() {
      disposed = true;
      downloadAbort.abort();
      await Promise.all([...pending, ...installing.values()]);
    },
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
      return entries()
        .filter((entry) => !engineId || entry.definition.id === engineId)
        .map((entry) => toEngine(entry));
    },

    async refreshModels(engineId) {
      const entry = entryById(engineId);
      if (!entry) throw new HttpError(404, `Unknown engine "${engineId}"`);
      await detectOne(entry, true);
      const current = entryById(engineId);
      if (!current) throw new HttpError(404, "This engine was removed. Reload Engines.");
      return toEngine(current);
    },

    addAccount(input) {
      const base = baseEntries().find((entry) => entry.definition.id === input.engineId);
      if (!base) throw new HttpError(404, "Choose an available engine for the account.");
      if (fakeOnly && input.command !== null)
        throw new HttpError(400, "Fake accounts must use the bundled fake command.");
      if (
        accounts.some(
          (a) => a.engineId === input.engineId && a.name.toLowerCase() === input.name.toLowerCase(),
        )
      ) {
        throw new HttpError(409, "An account with this name already exists for this engine.");
      }
      const id = `account-${newId()}`;
      const directory = join(deps.dataDir ?? dirname(db.filename), "accounts", id);
      mkdirSync(directory, { recursive: true, mode: 0o700 });
      db.query(
        "INSERT INTO engine_accounts (id, engine_id, name, command, directory) VALUES (?, ?, ?, ?, ?)",
      ).run(id, input.engineId, input.name, input.command, directory);
      accounts = readAccounts();
      const entry = accountEntry(base, id, { ...input, directory });
      const engine = toEngine(entry);
      bus.emit("engine.updated", { engine });
      void detectOne(entry);
      return engine;
    },

    updateAccount(engineId, patch) {
      const entry = entryById(engineId);
      const account = entry?.definition.account;
      if (!entry || !account) throw new HttpError(404, "This account no longer exists.");
      const next = { ...account, ...patch };
      if (fakeOnly && next.command !== null)
        throw new HttpError(400, "Fake accounts must use the bundled fake command.");
      transaction(db, () => {
        advanceRevision(engineId, patch.expectedRevision);
        if (
          accounts.some(
            (a) =>
              a.id !== engineId &&
              a.engineId === account.engineId &&
              a.name.toLowerCase() === next.name.toLowerCase(),
          )
        ) {
          throw new HttpError(409, "An account with this name already exists for this engine.");
        }
        db.query("UPDATE engine_accounts SET name = ?, command = ? WHERE id = ?").run(
          next.name,
          next.command,
          engineId,
        );
      });
      accounts = readAccounts();
      invalidate(engineId);
      const updated = entryById(engineId);
      if (!updated) throw new Error("The account could not be read after saving.");
      const engine = toEngine(updated);
      bus.emit("engine.updated", { engine });
      void detectOne(updated);
      return engine;
    },

    removeAccount(engineId, expectedRevision) {
      if (!entryById(engineId)?.definition.account)
        throw new HttpError(404, "This account no longer exists.");
      transaction(db, () => {
        advanceRevision(engineId, expectedRevision);
        const dependents = db
          .query<{ label: string }, [string]>(
            `SELECT 'Agent: ' || name AS label FROM agents WHERE engine_id = ?1
             UNION ALL
             SELECT CASE WHEN tasks.title IS NOT NULL THEN 'Task: ' || tasks.title
               WHEN sessions.kind = 'setup' THEN 'Setup chat (' || sessions.id || ')'
               ELSE 'Session ' || sessions.id END AS label
             FROM sessions LEFT JOIN tasks ON tasks.id = sessions.task_id
             WHERE sessions.engine_id = ?1`,
          )
          .all(engineId);
        if (dependents.length) {
          throw new HttpError(
            409,
            `This account is used by an Agent or a saved Session: ${dependents.map(({ label }) => label).join("; ")}. Reassign the Agents; keep the account while saved Sessions need its sign-in.`,
          );
        }
        db.query("DELETE FROM engine_accounts WHERE id = ?").run(engineId);
      });
      accounts = readAccounts();
      invalidate(engineId);
      bus.emit("engine.removed", { engineId });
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

    removeCustom(engineId, expectedRevision) {
      if (builtins.some((e) => e.definition.id === engineId)) {
        throw new HttpError(400, `"${engineId}" is a built-in engine and cannot be removed`);
      }
      if (!customs.some((c) => c.id === engineId)) {
        throw new HttpError(404, `No custom engine "${engineId}"`);
      }
      const remaining = customs.filter((c) => c.id !== engineId);
      if (accounts.some((account) => account.engineId === engineId))
        throw new HttpError(409, "Remove this engine's accounts first.");
      const { [engineId]: _forgotten, ...kept } = choices;
      transaction(db, () => {
        advanceRevision(engineId, expectedRevision);
        writeSetting(db, CUSTOM_KEY, remaining);
        writeSetting(db, CHOICES_KEY, kept);
      });
      customs = remaining;
      choices = kept;
      statuses.delete(engineId);
      discovered.delete(engineId);
      discovery.delete(engineId);
      inFlight.delete(engineId);
      bus.emit("engine.removed", { engineId });
    },

    setDriver(engineId, driver, expectedRevision) {
      const entry = entryById(engineId);
      if (!entry) throw new HttpError(404, `Unknown engine "${engineId}"`);
      if (!entry.definition.drivers.includes(driver)) {
        throw new HttpError(400, `${entry.definition.label} has no ${driver} driver`);
      }
      const updated = { ...drivers, [engineId]: driver };
      transaction(db, () => {
        advanceRevision(engineId, expectedRevision);
        writeSetting(db, DRIVERS_KEY, updated);
      });
      drivers = updated;
      invalidate(engineId);
      void detectOne(entry);
      const engine = toEngine(entry);
      bus.emit("engine.updated", { engine });
      return engine;
    },

    rememberChoices(engineId, reported, expectedRevision) {
      const entry = entryById(engineId);
      if (!entry || driverOf(entry.definition) !== "acp") return;
      if (expectedRevision !== undefined && expectedRevision !== revisionOf(engineId)) return;
      const next = { models: reported.models, modes: reported.modes };
      if (JSON.stringify(choices[engineId]) === JSON.stringify(next)) return;
      saveChoices(engineId, next);
      bus.emit("engine.updated", { engine: toEngine(entry) });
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
    {
      method: "PUT",
      path: "/api/engines/:id/enabled",
      async handler({ req, params }) {
        const { enabled, expectedRevision } = await readBody(req, engineEnabledInputSchema);
        return json(deps.engines.setEnabled(params.id ?? "", enabled, expectedRevision));
      },
    },
    { method: "GET", path: "/api/engines", handler: () => json(deps.engines.list()) },
    {
      method: "POST",
      path: "/api/engines/:id/adapter",
      handler: ({ params }) => json(deps.engines.downloadAdapter(params.id ?? ""), 202),
    },
    {
      method: "POST",
      path: "/api/engines/:id/models/refresh",
      waits: true,
      async handler({ params }) {
        return json(await deps.engines.refreshModels(params.id ?? ""));
      },
    },
    {
      method: "POST",
      path: "/api/engines/accounts",
      async handler({ req }) {
        return json(deps.engines.addAccount(await readBody(req, newEngineAccountSchema)), 201);
      },
    },
    {
      method: "PATCH",
      path: "/api/engines/accounts/:id",
      async handler({ req, params }) {
        return json(
          deps.engines.updateAccount(
            params.id ?? "",
            await readBody(req, engineAccountPatchSchema),
          ),
        );
      },
    },
    {
      method: "DELETE",
      path: "/api/engines/accounts/:id",
      async handler({ req, params }) {
        const { expectedRevision } = await readBody(req, revisionInputSchema);
        deps.engines.removeAccount(params.id ?? "", expectedRevision);
        return new Response(null, { status: 204 });
      },
    },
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
        const { driver, expectedRevision } = await readBody(req, engineDriverInputSchema);
        return json(deps.engines.setDriver(params.id ?? "", driver, expectedRevision));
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
      async handler({ req, params }) {
        const { expectedRevision } = await readBody(req, revisionInputSchema);
        deps.engines.removeCustom(params.id ?? "", expectedRevision);
        return new Response(null, { status: 204 });
      },
    },
  ];
}
