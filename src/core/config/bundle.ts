// Adapted from agetor (MIT). See THIRD_PARTY_NOTICES.md.

import {
  agentLaunchPatchSchema,
  type BundleEngine,
  bundleEngineSchema,
  EXPORT_FORMAT,
  EXPORT_VERSION,
  type ExportDocument,
  type ExportedAgent,
  type ExportSelection,
  exportSelectionSchema,
  type ImportPlan,
  type ImportRequest,
  type ImportResult,
  importRequestSchema,
} from "@shared/config";
import {
  type Agent,
  agentFields,
  type Engine,
  type Flow,
  type FlowGraph,
  flowGraphInputSchema,
  nameInput,
  visibleAs,
} from "@shared/contracts";
import { engineKind, KNOWN_ENGINE_KINDS, supportsWorkspaceEdits } from "@shared/engine-kind";
import { blockAgentIds, graphProblems, mapAgentIds } from "@shared/flow-graph";
import { newId } from "@shared/ids";
import {
  convertLegacyBundle,
  LEGACY_BUNDLE_FORMAT,
  legacyBundleSchema,
} from "@shared/legacy-bundle";
import * as L from "@shared/limits";
import { nameIdentity, unusedName } from "@shared/names";
import { expandSubflows } from "@shared/subflows";
import { z } from "zod";
import type { Bus } from "../bus";
import { type Db, transaction } from "../db/db";
import { agentToRow, insertRow, listAgents } from "../db/rows";
import type { EngineRegistry } from "../engines/types";
import { HttpError, json, type RouteModule, readBody } from "../http/server";
import type { AgentLaunchStore } from "./agent-launch";
import { hashOf } from "./project-file";

export interface FlowBundleStore {
  list(): Flow[];
  /** Synchronous and silent: the import publishes events only after commit. */
  insert(input: { name: string; graph: FlowGraph }): Flow;
}
interface BundleDeps {
  db: Db;
  bus: Bus;
  flows: FlowBundleStore;
  launch: AgentLaunchStore;
  engines: Pick<EngineRegistry, "list">;
}
const agentRefs = (graph: FlowGraph) => graph.blocks.flatMap(blockAgentIds);

function checkSize(document: unknown) {
  if (Buffer.byteLength(JSON.stringify(document) ?? "") > L.BUNDLE_MAX_BYTES) {
    throw new HttpError(413, "A bundle must be 2 MB or smaller. Export fewer agents or flows.");
  }
}
const slug = (name: string) =>
  name
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40) || "agent";

export function exportDocument(deps: BundleDeps, selection?: ExportSelection): ExportDocument {
  const allAgents = listAgents(deps.db);
  const allFlows = deps.flows.list();
  const selectedAgents = new Set(selection?.agentIds ?? allAgents.map((agent) => agent.id));
  const selectedFlows = new Set(selection?.flowIds ?? allFlows.map((flow) => flow.id));
  const flows = allFlows
    .filter((flow) => selectedFlows.has(flow.id))
    .map((flow) => {
      if (!flow.graph.blocks.some((block) => block.type === "subflow")) return flow;
      try {
        const graph = expandSubflows(
          flow.id,
          flow.graph,
          (id) => allFlows.find((entry) => entry.id === id)?.graph,
        );
        return { ...flow, graph };
      } catch (error) {
        throw new HttpError(
          400,
          `Cannot export "${flow.name}". ${error instanceof Error ? error.message : "Check the nested flows."}`,
        );
      }
    });
  if (flows.length !== selectedFlows.size)
    throw new HttpError(409, "A selected flow was deleted. Reload the list.");
  for (const flow of flows) for (const id of agentRefs(flow.graph)) selectedAgents.add(id);
  const chosen = allAgents.filter((agent) => selectedAgents.has(agent.id));
  if (chosen.length !== selectedAgents.size)
    throw new HttpError(
      409,
      "An agent required by this selection was deleted. Repair the flow or change the selection.",
    );
  if (selection && chosen.length + flows.length === 0)
    throw new HttpError(400, "Select at least one agent or flow.");
  const keys = new Map<string, string>();
  const taken = new Set<string>();
  const agents: ExportedAgent[] = chosen.map((agent) => {
    let key = slug(agent.name);
    for (let n = 2; taken.has(key); n++) key = `${slug(agent.name)}-${n}`;
    taken.add(key);
    keys.set(agent.id, key);
    return {
      key,
      name: agent.name,
      engineId: agent.engineId,
      model: agent.model,
      engineMode: agent.engineMode,
      autonomy: agent.autonomy,
      instructions: agent.instructions,
      skills: agent.skills,
      color: agent.color,
      args: deps.launch.extrasFor(agent.id).args,
    };
  });
  const available = deps.engines.list();
  const engines = [...new Set(agents.map((agent) => agent.engineId))].map((id): BundleEngine => {
    const engine = available.find((entry) => entry.id === id);
    return { id, kind: engine ? engineKind(engine) : null, label: engine?.label ?? id };
  });
  const document: ExportDocument = {
    format: EXPORT_FORMAT,
    version: EXPORT_VERSION,
    exportedAt: Date.now(),
    engines,
    agents,
    flows: flows.map((flow) => ({
      name: flow.name,
      graph: mapAgentIds(flow.graph, (id) => keys.get(id) ?? id),
    })),
  };
  // Validate the expanded selection through the same parser used at import.
  const { plan } = prepare(
    document,
    { agents: [], flows: [], engines: available, argsOf: () => [] },
    Object.fromEntries(engines.map((engine) => [engine.id, engine.id])),
  );
  if (plan.problems.length)
    throw new HttpError(
      400,
      `This selection cannot be imported: ${plan.problems.join(" ")} Repair it before exporting.`,
    );
  return document;
}

const envelopeSchema = z.object({
  format: z.literal(EXPORT_FORMAT, "This is not a Vataha export."),
  version: z.number().int().positive(),
  engines: z.array(bundleEngineSchema).max(L.IMPORT_AGENTS_MAX).default([]),
  agents: z.array(z.unknown()).max(L.IMPORT_AGENTS_MAX),
  flows: z.array(z.unknown()).max(L.IMPORT_FLOWS_MAX),
});
const importedAgentSchema = z.object({
  key: z.string().min(1).max(64).superRefine(visibleAs("command")),
  ...agentFields,
  skills: agentFields.skills.default([]),
  args: z.array(z.string()).max(L.AGENT_ARGS_MAX),
});
const importedFlowSchema = z.object({ name: nameInput, graph: flowGraphInputSchema });
type ImportedAgent = z.infer<typeof importedAgentSchema>;
interface Prepared {
  plan: ImportPlan;
  fingerprint: string;
  agents: { input: ImportedAgent; name: string }[];
  flows: { name: string; graph: FlowGraph }[];
  agentIds: Map<string, string>;
  skippedFlowIds: string[];
}

const firstIssue = (error: z.ZodError) => {
  const issue = error.issues[0];
  if (!issue) return "invalid.";
  const text = `${issue.path.join(".") || "value"}: ${issue.message}`;
  return /[.!?]$/.test(text) ? text : `${text}.`;
};
const sameAgent = (a: Agent, args: string[], b: ImportedAgent) =>
  a.engineId === b.engineId &&
  a.model === b.model &&
  a.engineMode === b.engineMode &&
  a.autonomy === b.autonomy &&
  a.instructions === b.instructions &&
  a.color === b.color &&
  JSON.stringify(a.skills) === JSON.stringify(b.skills) &&
  JSON.stringify(args) === JSON.stringify(b.args);
const planRow = (agent: ImportedAgent, sourceEngineId: string) => ({
  key: agent.key,
  name: agent.name,
  sourceEngineId,
  engineId: agent.engineId,
  model: agent.model,
  engineMode: agent.engineMode,
  autonomy: agent.autonomy,
  instructions: agent.instructions,
  skills: agent.skills,
  color: agent.color,
  args: agent.args,
});
// ponytail: engine modes do not declare whether they bypass permission prompts.
const SKIPS_PROMPTS =
  /bypass|yolo|full[-_ ]?access|danger|skip[-_ ]?permission|dont[-_]?ask|--force/i;
function actsWithoutAsking(name: string, agent: ImportedAgent): string[] {
  const warnings: string[] = [];
  if (agent.autonomy === "workspace")
    warnings.push(`"${name}" edits workspace files and runs commands without asking.`);
  if (agent.autonomy === "free")
    warnings.push(`"${name}" works freely: it runs commands and changes files without asking.`);
  if (agent.engineMode && SKIPS_PROMPTS.test(agent.engineMode))
    warnings.push(
      `"${name}" uses the engine mode "${agent.engineMode}", which may skip the engine's own permission prompts.`,
    );
  for (const arg of agent.args.filter((value) => SKIPS_PROMPTS.test(value)))
    warnings.push(
      `"${name}" passes "${arg}" to the engine, which may skip its own permission prompts.`,
    );
  return warnings;
}

/** Pure planning: no writes or random ids. The same inputs produce the same fingerprint. */
function prepare(
  raw: unknown,
  current: { agents: Agent[]; flows: Flow[]; engines: Engine[]; argsOf(id: string): string[] },
  mapping: Record<string, string>,
): Prepared {
  checkSize(raw);
  const plan: ImportPlan = { engines: [], agents: [], flows: [], problems: [], warnings: [] };
  if (raw && typeof raw === "object" && "format" in raw && raw.format === LEGACY_BUNDLE_FORMAT) {
    const legacy = legacyBundleSchema.safeParse(raw);
    if (!legacy.success)
      throw new HttpError(400, `Choose a valid v1 or v2 bundle. ${firstIssue(legacy.error)}`);
    raw = convertLegacyBundle(legacy.data, plan);
  }
  const envelope = envelopeSchema.safeParse(raw);
  if (!envelope.success)
    throw new HttpError(400, `This is not a Vataha export: ${firstIssue(envelope.error)}`);
  if (envelope.data.version !== EXPORT_VERSION)
    throw new HttpError(
      400,
      "This file comes from a newer version of Vataha. Update Vataha to import it.",
    );
  const prepared: Prepared = {
    plan,
    fingerprint: "",
    agents: [],
    flows: [],
    agentIds: new Map(),
    skippedFlowIds: [],
  };
  const descriptors = new Map<string, BundleEngine>();
  for (const descriptor of envelope.data.engines) {
    if (descriptors.has(descriptor.id))
      plan.problems.push(
        `Engine “${descriptor.id}” appears twice. Fix the bundle before importing.`,
      );
    descriptors.set(descriptor.id, descriptor);
  }
  const resolutions = new Map<string, { engine: Engine | null; reset: boolean }>();
  const resolveEngine = (sourceId: string) => {
    const cached = resolutions.get(sourceId);
    if (cached) return cached;
    const source = descriptors.get(sourceId) ?? {
      id: sourceId,
      label: sourceId,
      kind: KNOWN_ENGINE_KINDS.has(sourceId) ? sourceId : null,
    };
    const known = source.kind !== null && KNOWN_ENGINE_KINDS.has(source.kind);
    const explicit = Object.hasOwn(mapping, sourceId) ? mapping[sourceId] : undefined;
    const exact = current.engines.find(
      (engine) => engine.id === sourceId && engineKind(engine) === source.kind,
    );
    const builtin = current.engines.find(
      (engine) => engine.builtin && engineKind(engine) === source.kind,
    );
    let engine = explicit
      ? (current.engines.find((entry) => entry.id === explicit) ?? null)
      : known
        ? (exact ?? builtin ?? null)
        : null;
    if (engine && known && engineKind(engine) !== source.kind) {
      plan.problems.push(
        `“${source.label}” needs an engine of kind ${source.kind}. Choose a matching engine.`,
      );
      engine = null;
    } else if (!engine) {
      plan.problems.push(`Choose a local engine for “${source.label}”.`);
    }
    if (engine && !known)
      plan.warnings.push(
        `“${source.label}” has an unknown engine kind. Its models, modes and extra arguments will be reset for ${engine.label}.`,
      );
    if (engine && engine.id !== sourceId && known)
      plan.warnings.push(`“${source.label}” will use the local engine ${engine.label}.`);
    if (engine && !engine.followsRules)
      plan.warnings.push(
        `${engine.label} runs on the command line: Ask first is read-only; project rules cannot stop it.`,
      );
    plan.engines.push({ ...source, targetId: engine?.id ?? null, driver: engine?.driver ?? null });
    const result = { engine, reset: !known };
    resolutions.set(sourceId, result);
    return result;
  };
  const agentNames = new Set(current.agents.map((agent) => nameIdentity(agent.name)));
  const skipRevisions: { kind: string; id: string; revision: number }[] = [];
  for (const [index, item] of envelope.data.agents.entries()) {
    const parsed = importedAgentSchema.safeParse(item);
    const label = `Agent ${index + 1}`;
    if (!parsed.success) {
      plan.problems.push(`${label} was left out: ${firstIssue(parsed.error)}`);
      continue;
    }
    const source = parsed.data;
    const args = agentLaunchPatchSchema.safeParse({ args: source.args, expectedRevision: 1 });
    if (!args.success) {
      plan.problems.push(`${label} ("${source.name}") was left out: ${firstIssue(args.error)}`);
      continue;
    }
    if (prepared.agentIds.has(source.key)) {
      plan.problems.push(
        `${label} ("${source.name}") was left out: another agent in the file uses the key "${source.key}".`,
      );
      continue;
    }
    const { engine, reset } = resolveEngine(source.engineId);
    if (source.autonomy === "workspace" && !supportsWorkspaceEdits(engine)) {
      plan.problems.push(
        `${label} ("${source.name}") was left out. Edit workspace requires the Codex command line.`,
      );
      continue;
    }
    const agent = {
      ...source,
      engineId: engine?.id ?? source.engineId,
      ...(reset ? { model: null, engineMode: null, args: [] } : {}),
    };
    const same = current.agents.find(
      (entry) =>
        nameIdentity(entry.name) === nameIdentity(agent.name) &&
        sameAgent(entry, current.argsOf(entry.id), agent),
    );
    if (same) {
      prepared.agentIds.set(agent.key, same.id);
      skipRevisions.push({ kind: "agent", id: same.id, revision: same.revision });
      plan.agents.push({
        ...planRow(agent, source.engineId),
        action: "skip",
        finalName: same.name,
      });
      continue;
    }
    const clash = agentNames.has(nameIdentity(agent.name));
    const finalName = clash ? unusedName(agent.name, agentNames, "imported") : agent.name;
    agentNames.add(nameIdentity(finalName));
    prepared.agents.push({ input: agent, name: finalName });
    // File-local placeholders are never persisted; commit allocates actual ids.
    prepared.agentIds.set(agent.key, `new:${agent.key}`);
    plan.agents.push({
      ...planRow(agent, source.engineId),
      action: clash ? "rename" : "create",
      finalName,
    });
    plan.warnings.push(...actsWithoutAsking(finalName, agent));
  }
  const flowNames = new Set(current.flows.map((flow) => nameIdentity(flow.name)));
  for (const [index, item] of envelope.data.flows.entries()) {
    const parsed = importedFlowSchema.safeParse(item);
    const label = `Flow ${index + 1}`;
    if (!parsed.success) {
      plan.problems.push(`${label} was left out: ${firstIssue(parsed.error)}`);
      continue;
    }
    const { name, graph } = parsed.data;
    const problem = graph.blocks.some((block) => block.type === "subflow")
      ? "Subflow references cannot be imported. Import the flows separately and reconnect them in the editor."
      : graphProblems(graph)[0];
    if (problem) {
      plan.problems.push(`${label} ("${name}") was left out: ${problem}`);
      continue;
    }
    const missing = agentRefs(graph).find((key) => !prepared.agentIds.has(key));
    if (missing !== undefined) {
      plan.problems.push(
        `${label} ("${name}") was left out: it uses the agent "${missing}", which is not imported.`,
      );
      continue;
    }
    const mapped = mapAgentIds(graph, (key) => prepared.agentIds.get(key) ?? key);
    const same = current.flows.find(
      (flow) =>
        nameIdentity(flow.name) === nameIdentity(name) &&
        JSON.stringify(flow.graph) === JSON.stringify(mapped),
    );
    if (same) {
      if (prepared.skippedFlowIds.includes(same.id)) continue;
      prepared.skippedFlowIds.push(same.id);
      skipRevisions.push({ kind: "flow", id: same.id, revision: same.revision });
      plan.flows.push({ name, graph, action: "skip", finalName: same.name });
      continue;
    }
    const clash = flowNames.has(nameIdentity(name));
    const finalName = clash ? unusedName(name, flowNames, "imported") : name;
    flowNames.add(nameIdentity(finalName));
    prepared.flows.push({ name: finalName, graph });
    plan.flows.push({ name, graph, action: clash ? "rename" : "create", finalName });
  }
  plan.warnings = [...new Set(plan.warnings)];
  // Driver/launch changes matter even when the selected engine id stayed the same.
  const engines = [...resolutions.values()].flatMap(({ engine }) =>
    engine
      ? [
          {
            id: engine.id,
            revision: engine.revision,
            enabled: engine.enabled !== false,
            driver: engine.driver,
            launch: engine.launch,
            exec: engine.exec,
            models: engine.models,
            modes: engine.modes,
            modeSupport: engine.modeSupport,
          },
        ]
      : [],
  );
  prepared.fingerprint = hashOf(JSON.stringify({ plan, skipRevisions, engines }));
  return prepared;
}

export function importDocument(
  deps: BundleDeps,
  raw: unknown,
  options: Pick<ImportRequest, "dryRun" | "engineMapping" | "fingerprint">,
): ImportResult {
  const read = () => ({
    agents: listAgents(deps.db),
    flows: deps.flows.list(),
    engines: deps.engines.list(),
    argsOf: (id: string) => deps.launch.extrasFor(id).args,
  });
  if (options.dryRun) {
    const prepared = prepare(raw, read(), options.engineMapping);
    return {
      applied: false,
      fingerprint: prepared.fingerprint,
      plan: prepared.plan,
      agentIds: {},
      flowIds: [],
    };
  }
  const { prepared, agents, flows } = transaction(deps.db, () => {
    const prepared = prepare(raw, read(), options.engineMapping);
    if (!options.fingerprint)
      throw new HttpError(400, "Preview this bundle before confirming the import.");
    if (prepared.fingerprint !== options.fingerprint)
      throw new HttpError(409, "The import plan changed. Preview it again before confirming.");
    if (prepared.plan.problems.length)
      throw new HttpError(
        400,
        "Resolve every problem in the preview before importing. Nothing was created.",
      );
    const now = Date.now();
    const agents = prepared.agents.map(({ input, name }): Agent => {
      const { key, args, ...fields } = input;
      const agent: Agent = {
        ...fields,
        id: newId(),
        name,
        revision: 0,
        createdAt: now,
        updatedAt: now,
      };
      insertRow(deps.db, "agents", agentToRow(agent));
      prepared.agentIds.set(key, agent.id);
      if (args.length)
        deps.db
          .query("INSERT INTO agent_launch (agent_id, args, env) VALUES (?1, ?2, '{}')")
          .run(agent.id, JSON.stringify(args));
      return agent;
    });
    const flows = prepared.flows.map((flow) =>
      deps.flows.insert({
        ...flow,
        graph: mapAgentIds(flow.graph, (key) => prepared.agentIds.get(key) ?? key),
      }),
    );
    return { prepared, agents, flows };
  });
  for (const agent of agents) deps.bus.emit("agent.updated", { agent });
  for (const flow of flows) deps.bus.emit("flow.updated", { flow });
  return {
    applied: true,
    fingerprint: prepared.fingerprint,
    plan: prepared.plan,
    agentIds: Object.fromEntries(prepared.agentIds),
    flowIds: [...flows.map((flow) => flow.id), ...prepared.skippedFlowIds],
  };
}

export function bundleRoutes(deps: BundleDeps): RouteModule {
  return [
    { method: "GET", path: "/api/export", handler: () => json(exportDocument(deps)) },
    {
      method: "POST",
      path: "/api/export",
      handler: async ({ req }) =>
        json(exportDocument(deps, await readBody(req, exportSelectionSchema))),
    },
    {
      method: "POST",
      path: "/api/import",
      handler: async ({ req }) => {
        const { document, ...options } = await readBody(req, importRequestSchema);
        return json(importDocument(deps, document, options), options.dryRun ? 200 : 201);
      },
    },
  ];
}
