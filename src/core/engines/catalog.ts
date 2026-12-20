// Adapted from agetor (MIT). See THIRD_PARTY_NOTICES.md.

import { isAbsolute } from "node:path";
import type {
  EngineChoice,
  EngineDefinition,
  EngineStatus,
  ExecAdapterId,
} from "@shared/contracts";
import { codexQuota, type EngineQuota, engineQuotaSchema } from "@shared/quota";
import pkg from "../../../package.json" with { type: "json" };
import { isInside } from "../platform/paths";
import { resolveExecutable, runFor } from "../platform/process";
import { engineEnvironment } from "./environment";
import { isRecord, str } from "./exec/common";

/** How long model discovery may take before the curated list is used. */
export const DISCOVERY_TIMEOUT_MS = 15_000;

export interface CatalogModel {
  id: string;
  name: string;
  description: string | null;
  /** Effort ids the model takes, strongest first; empty when it takes none. */
  efforts: string[];
  /** Oldest CLI version that can run the model. */
  minVersion?: string;
}

export interface ExecCatalog {
  models: CatalogModel[];
  defaultModel: string;
  /** Used when the model takes it; otherwise the model's first (strongest-but-one) effort. */
  defaultEffort: string | null;
  installHint: string;
  loginHint: string;
  /** Homebrew formula or cask, for the upgrade hint of a Homebrew install. */
  brew: string | null;
  /** The CLI's own update command, when it has one. */
  updateCommand: string | null;
  /** Arguments that exit 0 when signed in; null when the CLI has no such command. */
  loginProbe: string[] | null;
}

/** Reasoning efforts, shown as an exec engine's modes. */
export const EFFORT_CHOICES: EngineChoice[] = [
  { id: "ultra", name: "Ultra", description: "Maximum reasoning plus automatic sub-agents." },
  { id: "max", name: "Max", description: "Maximum reasoning effort." },
  { id: "xhigh", name: "Extra high", description: "Extended reasoning for long work." },
  { id: "high", name: "High", description: "Deep reasoning." },
  { id: "medium", name: "Medium", description: "Balanced speed and depth." },
  { id: "low", name: "Low", description: "Fast; for simple tasks." },
  { id: "none", name: "No thinking", description: "Skip reasoning where the model allows." },
];

const SOL_EFFORTS = ["ultra", "max", "xhigh", "high", "medium", "low"];
const LEVELS = ["max", "xhigh", "high", "medium", "low"];

export const EXEC_CATALOGS: Record<ExecAdapterId, ExecCatalog> = {
  codex: {
    models: [
      {
        id: "gpt-6.1-sol",
        name: "GPT-6.1 Sol",
        description: "Near-Astra quality for coding and agentic work at Sol's price.",
        efforts: SOL_EFFORTS,
        minVersion: "0.159.0",
      },
      {
        id: "gpt-6-astra",
        name: "GPT-6 Astra",
        description: "OpenAI's most capable model.",
        efforts: SOL_EFFORTS,
        minVersion: "0.153.0",
      },
      {
        id: "gpt-6-sol",
        name: "GPT-6 Sol",
        description: "Previous Sol.",
        efforts: [...SOL_EFFORTS, "none"],
        minVersion: "0.155.0",
      },
      {
        id: "gpt-6-luna",
        name: "GPT-6 Luna",
        description: "Fastest, lowest-cost GPT-6.",
        efforts: [...LEVELS, "none"],
        minVersion: "0.155.0",
      },
    ],
    defaultModel: "gpt-6.1-sol",
    defaultEffort: "high",
    installHint: "npm install -g @openai/codex",
    loginHint: "Sign in with `codex login`.",
    brew: "codex",
    updateCommand: null,
    loginProbe: ["login", "status"],
  },
  gemini: {
    models: [
      {
        id: "gemini-3.1-pro-preview",
        name: "Gemini 3.1 Pro (preview)",
        description: "Current flagship.",
        efforts: [],
      },
      {
        id: "gemini-4-argon",
        name: "Gemini 4 Argon",
        description: "Most capable; needs a paid Gemini API or Agent Platform key.",
        efforts: [],
      },
      {
        id: "gemini-3.8-flash",
        name: "Gemini 3.8 Flash",
        description: "Long-horizon coding at Flash cost.",
        efforts: [],
      },
      {
        id: "gemini-2.5-pro",
        name: "Gemini 2.5 Pro",
        description: "Prior stable flagship.",
        efforts: [],
      },
      {
        id: "gemini-2.5-flash",
        name: "Gemini 2.5 Flash",
        description: "Fast, lower cost.",
        efforts: [],
      },
    ],
    defaultModel: "gemini-3.1-pro-preview",
    defaultEffort: null,
    installHint: "npm install -g @google/gemini-cli",
    loginHint:
      "Run `gemini` once and sign in, or set GEMINI_API_KEY. Google AI Pro/Ultra sign-ins are no longer served by Gemini CLI; use Antigravity for those.",
    brew: "gemini-cli",
    updateCommand: null,
    loginProbe: null,
  },
  cursor: {
    models: [
      {
        id: "grok-4.7",
        name: "Grok 4.7",
        description: "Cursor-hosted Grok 4.7; needs cursor-agent 2026.09.18 or newer.",
        efforts: ["xhigh", "high", "medium", "low"],
      },
      { id: "auto", name: "Auto", description: "Cursor picks the model.", efforts: [] },
      { id: "composer-2.5", name: "Composer 2.5", description: "Cursor's own model.", efforts: [] },
      {
        id: "claude-opus-5-5",
        name: "Opus 5.5",
        description: "Anthropic via Cursor.",
        efforts: LEVELS,
      },
      {
        id: "claude-sonnet-5-5",
        name: "Sonnet 5.5",
        description: "Anthropic via Cursor.",
        efforts: LEVELS,
      },
      {
        id: "gpt-5.6-sol",
        name: "GPT-5.6 Sol",
        description: "OpenAI via Cursor.",
        efforts: [...LEVELS, "none"],
      },
    ],
    defaultModel: "grok-4.7",
    defaultEffort: "high",
    installHint: "curl https://cursor.com/install -fsS | bash",
    loginHint: "Sign in with `cursor-agent login`.",
    brew: null,
    updateCommand: "cursor-agent update",
    loginProbe: null,
  },
  antigravity: {
    // Antigravity puts the effort in the model id; `agy models` lists what the account has.
    models: [
      {
        id: "gemini-3.8-flash-high",
        name: "Gemini 3.8 Flash (High)",
        description: null,
        efforts: [],
      },
      {
        id: "gemini-3.8-flash-medium",
        name: "Gemini 3.8 Flash (Medium)",
        description: null,
        efforts: [],
      },
      {
        id: "gemini-3.8-flash-low",
        name: "Gemini 3.8 Flash (Low)",
        description: null,
        efforts: [],
      },
      { id: "gemini-3.1-pro-high", name: "Gemini 3.1 Pro (High)", description: null, efforts: [] },
      {
        id: "claude-opus-5-5-high",
        name: "Claude Opus 5.5 (High)",
        description: null,
        efforts: [],
      },
      {
        id: "claude-sonnet-5-5-high",
        name: "Claude Sonnet 5.5 (High)",
        description: null,
        efforts: [],
      },
    ],
    defaultModel: "gemini-3.8-flash-high",
    defaultEffort: null,
    installHint: "brew install --cask antigravity-cli",
    loginHint: "Sign in with `agy login`.",
    brew: "antigravity-cli",
    updateCommand: "agy update",
    loginProbe: null,
  },
};

/**
 * The models to offer. When the CLI listed what the account can run, those (with the curated
 * efforts, version floors and descriptions where it gave none); otherwise the curated list.
 */
export function mergeModels(curated: CatalogModel[], discovered: CatalogModel[]): CatalogModel[] {
  if (discovered.length === 0) return curated;
  const byId = new Map(curated.map((m) => [m.id, m]));
  return discovered.map((m) => {
    const known = byId.get(m.id);
    if (!known) return m;
    return {
      ...known,
      name: m.name || known.name,
      description: m.description ?? known.description,
      efforts: m.efforts.length > 0 ? m.efforts : known.efforts,
    };
  });
}

/** The effort to run with: the requested one when the model takes it, else its default. */
export function effortFor(
  catalog: ExecCatalog,
  model: CatalogModel | undefined,
  requested: string | null,
): { effort: string | null; dropped: boolean } {
  // A model the catalog does not know gets the effort as asked; the CLI judges it.
  if (!model) return { effort: requested, dropped: false };
  const efforts = model.efforts;
  if (efforts.length === 0) return { effort: null, dropped: requested !== null };
  if (requested && efforts.includes(requested)) return { effort: requested, dropped: false };
  const fallback =
    catalog.defaultEffort && efforts.includes(catalog.defaultEffort)
      ? catalog.defaultEffort
      : (efforts[0] ?? null);
  return { effort: fallback, dropped: requested !== null };
}

/** The model id the CLI takes: Cursor names each effort level as its own model. */
export function cliModel(adapter: ExecAdapterId, model: string, effort: string | null): string {
  return adapter === "cursor" && effort ? `${model}-${effort}` : model;
}

// ─── Versions ────────────────────────────────────────────────────────────────────────────

const VERSION_RE = /(\d+)\.(\d+)\.(\d+)(-[0-9A-Za-z.-]+)?/;

/**
 * True when `installed` is at least `floor`. A version that does not parse never blocks, and
 * neither does a pre-release of exactly the floor version.
 */
export function versionSatisfies(installed: string | null, floor: string): boolean {
  const have = installed?.match(VERSION_RE);
  const need = floor.match(VERSION_RE);
  if (!have || !need) return true;
  for (let i = 1; i <= 3; i++) {
    const diff = Number(have[i]) - Number(need[i]);
    if (diff !== 0) return diff > 0;
  }
  return true;
}

const HOMEBREW_ROOTS = ["/opt/homebrew", "/home/linuxbrew"];

/** How to upgrade the CLI at `binary`: Homebrew when it came from there, else its own way. */
export function upgradeHint(catalog: ExecCatalog, binary: string | null): string {
  const path = binary?.replaceAll("\\", "/") ?? "";
  const homebrew =
    binary !== null &&
    !path.includes("/node_modules/") &&
    (path.includes("/usr/local/Cellar/") ||
      path.includes("/Caskroom/") ||
      (isAbsolute(binary) && HOMEBREW_ROOTS.some((root) => isInside(binary, root))));
  if (homebrew && catalog.brew) return `brew upgrade ${catalog.brew}`;
  return catalog.updateCommand ?? catalog.installHint;
}

/** Why `model` cannot run on the installed CLI, with the fix; null when it can. */
export function versionProblem(
  label: string,
  catalog: ExecCatalog,
  model: CatalogModel | undefined,
  installed: string | null,
  binary: string | null,
): string | null {
  if (!model?.minVersion || versionSatisfies(installed, model.minVersion)) return null;
  return `${model.name} needs ${label} ${model.minVersion} or newer; this one is ${installed}. Upgrade: \`${upgradeHint(catalog, binary)}\`.`;
}

// ─── Discovery ───────────────────────────────────────────────────────────────────────────

/** Keep optional account reads independent so a usage timeout cannot hide the model list. */
async function codexAppServer(
  stdin: Bun.FileSink,
  stdout: ReadableStream<Uint8Array>,
  quotaOnly = false,
) {
  const send = (message: object) => {
    stdin.write(`${JSON.stringify(message)}\n`);
    stdin.flush();
  };
  const reader = stdout.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  async function answer(id: number): Promise<Record<string, unknown> | null> {
    for (;;) {
      const newline = buffer.indexOf("\n");
      if (newline >= 0) {
        const line = buffer.slice(0, newline);
        buffer = buffer.slice(newline + 1);
        try {
          const message: unknown = JSON.parse(line);
          if (isRecord(message) && message.id === id) {
            return isRecord(message.result) ? message.result : null;
          }
        } catch {
          // Not a JSON-RPC line.
        }
        continue;
      }
      const { value, done } = await reader.read();
      if (done) return null;
      buffer += decoder.decode(value, { stream: true });
    }
  }
  send({
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: { clientInfo: { name: "vataha", title: "Vataha", version: pkg.version } },
  });
  if (!(await answer(1))) return null;
  send({ jsonrpc: "2.0", method: "initialized", params: {} });
  if (quotaOnly) {
    send({
      jsonrpc: "2.0",
      id: 2,
      method: "account/rateLimits/read",
      params: { excludeResetCreditDetails: true },
    });
    const snapshot = codexQuota(await answer(2), Date.now());
    return snapshot ? JSON.stringify(snapshot) : null;
  }
  const data: unknown[] = [];
  let cursor: string | null = null;
  for (let id = 2; id < 12; id++) {
    send({ jsonrpc: "2.0", id, method: "model/list", params: cursor ? { cursor } : {} });
    const result = await answer(id);
    if (!result) return null;
    if (Array.isArray(result.data)) data.push(...result.data);
    cursor = str(result.nextCursor);
    if (!cursor) break;
  }
  return JSON.stringify(data);
}

export function parseCodexModels(json: string): CatalogModel[] {
  const data: unknown = JSON.parse(json);
  if (!Array.isArray(data)) return [];
  const seen = new Set<string>();
  return data.flatMap((entry): CatalogModel[] => {
    if (!isRecord(entry) || entry.hidden === true) return [];
    const id = str(entry.id) ?? str(entry.model);
    if (!id || seen.has(id)) return [];
    seen.add(id);
    const efforts = Array.isArray(entry.supportedReasoningEfforts)
      ? entry.supportedReasoningEfforts.flatMap((e) => {
          const effort = isRecord(e) ? str(e.reasoningEffort) : null;
          return effort ? [effort] : [];
        })
      : [];
    return [
      { id, name: str(entry.displayName) ?? id, description: str(entry.description), efforts },
    ];
  });
}

/** `agy models` prints `id<TAB>Name` per model after a status line. */
export function parseAntigravityModels(text: string): CatalogModel[] {
  return text.split(/\r?\n/).flatMap((line): CatalogModel[] => {
    const [id, name] = line.split("\t");
    if (!id?.trim() || name === undefined || /\s/.test(id.trim())) return [];
    return [{ id: id.trim(), name: name.trim() || id.trim(), description: null, efforts: [] }];
  });
}

/** Reported models; null on failure, empty only when this CLI has no discovery command. */
export async function discoverModels(
  adapter: ExecAdapterId,
  binary: string,
  env: Record<string, string | undefined>,
  timeoutMs = DISCOVERY_TIMEOUT_MS,
  args: readonly string[] = [],
): Promise<CatalogModel[] | null> {
  try {
    if (adapter === "codex") {
      const run = await runFor([binary, ...args, "app-server"], env, timeoutMs, codexAppServer);
      const models = run ? parseCodexModels(run.out) : [];
      return models.length ? models : null;
    }
    if (adapter === "antigravity") {
      const run = await runFor([binary, ...args, "models"], env, timeoutMs);
      const models = run?.code === 0 ? parseAntigravityModels(run.out) : [];
      return models.length ? models : null;
    }
  } catch {
    // The registry reports a retryable failure without exposing CLI output or credentials.
    return null;
  }
  return [];
}

/** null when the CLI has no sign-in check or it did not answer; true or false otherwise. */
export async function checkLogin(
  catalog: ExecCatalog,
  binary: string,
  env: Record<string, string | undefined>,
  timeoutMs = DISCOVERY_TIMEOUT_MS,
  args: readonly string[] = [],
): Promise<boolean | null> {
  if (!catalog.loginProbe) return null;
  const run = await runFor([binary, ...args, ...catalog.loginProbe], env, timeoutMs);
  return run ? run.code === 0 : null;
}

async function readCodexQuota(
  binary: string,
  env: Record<string, string | undefined>,
  args: readonly string[],
): Promise<EngineQuota | null> {
  const result = await runFor(
    [binary, ...args, "app-server"],
    env,
    DISCOVERY_TIMEOUT_MS,
    (stdin, stdout) => codexAppServer(stdin, stdout, true),
  );
  return result ? engineQuotaSchema.parse(JSON.parse(result.out)) : null;
}

/** Sign-in and version-floor problems of a command-line engine, worded with their fix. */
export async function execReadiness(
  definition: EngineDefinition,
  status: EngineStatus,
  probe: {
    checkLogin: typeof checkLogin;
    discoverModels: typeof discoverModels;
    readCodexQuota?: typeof readCodexQuota;
  } = {
    checkLogin,
    discoverModels,
    readCodexQuota,
  },
): Promise<{
  status: EngineStatus;
  discovered: CatalogModel[] | null;
  quota?: EngineQuota | null;
}> {
  const exec = definition.exec;
  if (!exec || !status.installed) return { status, discovered: null };
  const catalog = EXEC_CATALOGS[exec.adapter];
  const env = engineEnvironment(exec);
  const binary = resolveExecutable(exec.command, env);
  if (!binary) return { status, discovered: null };
  const [loggedIn, discovered] = await Promise.all([
    probe.checkLogin(catalog, binary, env, DISCOVERY_TIMEOUT_MS, exec.args),
    probe
      .discoverModels(exec.adapter, binary, env, DISCOVERY_TIMEOUT_MS, exec.args)
      .catch(() => null),
  ]);
  const notices: string[] = [];
  let quota: EngineQuota | null | undefined;
  if (
    exec.adapter === "codex" &&
    probe.readCodexQuota &&
    (definition.id === "codex" || definition.account)
  ) {
    // An optional usage probe must not make a signed-in engine unavailable.
    quota =
      loggedIn === true
        ? await probe.readCodexQuota(binary, env, exec.args).catch(() => null)
        : null;
  }
  if (loggedIn === false)
    notices.push(
      definition.account
        ? "Not signed in. Use this account's sign-in command in Settings → Engines."
        : `Not signed in. ${catalog.loginHint}`,
    );
  // Against the curated default: an older CLI does not even list it.
  const model = catalog.models.find((m) => m.id === catalog.defaultModel);
  if (model?.minVersion && !versionSatisfies(status.version, model.minVersion)) {
    notices.push(
      `${model.name} needs ${definition.label} ${model.minVersion} or newer; this one is ${status.version}. Upgrade: \`${upgradeHint(catalog, binary)}\`.`,
    );
  }
  return {
    status: { ...status, loggedIn, notice: notices.length > 0 ? notices.join(" ") : null },
    discovered,
    quota,
  };
}
