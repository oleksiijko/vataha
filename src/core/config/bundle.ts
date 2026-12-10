// Adapted from agetor (MIT). See THIRD_PARTY_NOTICES.md.
//
// Export and import of agents and flows (docs/ARCHITECTURE.md, section 19): one versioned
// JSON document without secrets. An import is planned first (created, renamed on a name
// clash, skipped when an identical one exists, problems); applying runs the same planning
// again inside one transaction, so what is written is exactly what a preview of the same
// database shows. Imported text is checked for characters a preview cannot show.

import {
  agentLaunchPatchSchema,
  EXPORT_FORMAT,
  EXPORT_VERSION,
  type ExportDocument,
  type ExportedAgent,
  type ImportPlan,
  type ImportResult,
  importRequestSchema,
} from "@shared/config";
import {
  type Agent,
  agentFields,
  type Flow,
  type FlowGraph,
  flowGraphInputSchema,
  nameInput,
  visibleAs,
} from "@shared/contracts";
import { newId } from "@shared/ids";
import * as L from "@shared/limits";
import { z } from "zod";
import type { Bus } from "../bus";
import { type Db, transaction } from "../db/db";
import { agentToRow, flowToRow, insertRow, listAgents, listFlows } from "../db/rows";
import { blockAgentIds, graphProblems, mapAgentIds } from "../flows/graph";
import { HttpError, json, type RouteModule, readBody } from "../http/server";
import type { AgentLaunchStore } from "./agent-launch";

/** Flow storage belongs to the flows service; the core wires it in (see main.ts). */
export interface FlowBundleStore {
  list(): Flow[];
  /** Synchronous and silent: it runs inside the import's transaction; events follow the commit. */
  insert(input: { name: string; graph: FlowGraph }): Flow;
}

// ─── Export ──────────────────────────────────────────────────────────────────────────────

const slug = (name: string) =>
  name
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40) || "agent";

const agentRefs = (graph: FlowGraph): string[] => graph.blocks.flatMap(blockAgentIds);

export function exportDocument(deps: {
  db: Db;
  flows: FlowBundleStore;
  launch: AgentLaunchStore;
  now?: number;
}): ExportDocument {
  const keys = new Map<string, string>();
  const taken = new Set<string>();
  const agents: ExportedAgent[] = listAgents(deps.db).map((agent) => {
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
      color: agent.color,
      args: deps.launch.extrasFor(agent.id).args,
    };
  });
  return {
    format: EXPORT_FORMAT,
    version: EXPORT_VERSION,
    exportedAt: deps.now ?? Date.now(),
    agents,
    flows: deps.flows.list().map((flow) => ({
      name: flow.name,
      // An agent deleted since keeps a key no agent in the file has; the import reports it.
      graph: mapAgentIds(flow.graph, (id) => keys.get(id) ?? `missing-${id}`),
    })),
  };
}

// ─── Planning ────────────────────────────────────────────────────────────────────────────

const envelopeSchema = z.object({
  format: z.literal(EXPORT_FORMAT, "This is not a Vataha export."),
  version: z.number().int().positive(),
  agents: z.array(z.unknown()).max(L.IMPORT_AGENTS_MAX),
  flows: z.array(z.unknown()).max(L.IMPORT_FLOWS_MAX),
});

// An agent's fields with the checks POST /api/agents runs (hidden characters included);
// its arguments are checked by the launch schema below.
const importedAgentSchema = z.object({
  key: z.string().min(1).max(64).superRefine(visibleAs("command")),
  ...agentFields,
  args: z.array(z.string()).max(L.AGENT_ARGS_MAX),
});
const importedFlowSchema = z.object({ name: nameInput, graph: flowGraphInputSchema });

type ImportedAgent = z.infer<typeof importedAgentSchema>;

interface Prepared {
  plan: ImportPlan;
  agents: { agent: Agent; args: string[] }[];
  flows: { name: string; graph: FlowGraph }[];
  agentIds: Map<string, string>;
  skippedFlowIds: string[];
}

const fold = (name: string) => name.normalize("NFC").toLowerCase();

/** `name (imported)`, `name (imported 2)`, …: the first one nobody uses, within NAME_MAX. */
function importedName(name: string, taken: Set<string>): string {
  for (let n = 1; ; n++) {
    const suffix = n === 1 ? " (imported)" : ` (imported ${n})`;
    const candidate =
      [...name]
        .slice(0, L.NAME_MAX - suffix.length)
        .join("")
        .trimEnd() + suffix;
    if (!taken.has(fold(candidate))) return candidate;
  }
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
  JSON.stringify(args) === JSON.stringify(b.args);

/** An agent as the preview shows it, before it is written. */
const planRow = (agent: ImportedAgent) => ({
  key: agent.key,
  name: agent.name,
  engineId: agent.engineId,
  model: agent.model,
  engineMode: agent.engineMode,
  autonomy: agent.autonomy,
  instructions: agent.instructions.split("\n").slice(0, 3).join("\n").slice(0, 300),
  args: agent.args,
});

// ponytail: a name heuristic; engines do not say which of their modes skip their prompts.
const SKIPS_PROMPTS =
  /bypass|yolo|full[-_ ]?access|danger|skip[-_ ]?permission|dont[-_]?ask|--force/i;

/** Why the imported agent would act without asking the user, one sentence each. */
function actsWithoutAsking(name: string, agent: ImportedAgent): string[] {
  const warnings: string[] = [];
  if (agent.autonomy === "free") {
    warnings.push(`"${name}" works freely: it runs commands and changes files without asking.`);
  }
  if (agent.engineMode && SKIPS_PROMPTS.test(agent.engineMode)) {
    warnings.push(
      `"${name}" uses the engine mode "${agent.engineMode}", which may skip the engine's own permission prompts.`,
    );
  }
  for (const arg of agent.args.filter((a) => SKIPS_PROMPTS.test(a))) {
    warnings.push(
      `"${name}" passes "${arg}" to the engine, which may skip its own permission prompts.`,
    );
  }
  return warnings;
}

function prepare(
  raw: unknown,
  current: { agents: Agent[]; flows: Flow[]; argsOf(agentId: string): string[] },
): Prepared {
  if (typeof raw !== "object" || raw === null)
    throw new HttpError(400, "This is not a Vataha export.");
  const version = (raw as { version?: unknown }).version;
  if (typeof version === "number" && version > EXPORT_VERSION) {
    throw new HttpError(
      400,
      "This file comes from a newer version of Vataha. Update Vataha to import it.",
    );
  }
  const envelope = envelopeSchema.safeParse(raw);
  if (!envelope.success)
    throw new HttpError(400, `This is not a Vataha export: ${firstIssue(envelope.error)}`);

  const problems: string[] = [];
  const warnings: string[] = [];
  const plan: ImportPlan = { agents: [], flows: [], problems, warnings };
  const prepared: Prepared = {
    plan,
    agents: [],
    flows: [],
    agentIds: new Map(),
    skippedFlowIds: [],
  };
  const agentNames = new Set(current.agents.map((a) => fold(a.name)));
  const now = Date.now();

  for (const [i, item] of envelope.data.agents.entries()) {
    const parsed = importedAgentSchema.safeParse(item);
    const label = `Agent ${i + 1}`;
    if (!parsed.success) {
      problems.push(`${label} was left out: ${firstIssue(parsed.error)}`);
      continue;
    }
    const agent = parsed.data;
    const args = agentLaunchPatchSchema.safeParse({ args: agent.args });
    if (!args.success) {
      problems.push(`${label} ("${agent.name}") was left out: ${firstIssue(args.error)}`);
      continue;
    }
    if (prepared.agentIds.has(agent.key)) {
      problems.push(
        `${label} ("${agent.name}") was left out: another agent in the file uses the key "${agent.key}".`,
      );
      continue;
    }
    const same = current.agents.find(
      (a) => fold(a.name) === fold(agent.name) && sameAgent(a, current.argsOf(a.id), agent),
    );
    if (same) {
      prepared.agentIds.set(agent.key, same.id);
      plan.agents.push({ ...planRow(agent), action: "skip", finalName: same.name });
      continue;
    }
    const clash = agentNames.has(fold(agent.name));
    const finalName = clash ? importedName(agent.name, agentNames) : agent.name;
    agentNames.add(fold(finalName));
    const created: Agent = {
      id: newId(),
      name: finalName,
      engineId: agent.engineId,
      model: agent.model,
      engineMode: agent.engineMode,
      autonomy: agent.autonomy,
      instructions: agent.instructions,
      color: agent.color,
      createdAt: now,
      updatedAt: now,
    };
    prepared.agents.push({ agent: created, args: agent.args });
    prepared.agentIds.set(agent.key, created.id);
    plan.agents.push({ ...planRow(agent), action: clash ? "rename" : "create", finalName });
    warnings.push(...actsWithoutAsking(finalName, agent));
  }

  const flowNames = new Set(current.flows.map((f) => fold(f.name)));
  for (const [i, item] of envelope.data.flows.entries()) {
    const parsed = importedFlowSchema.safeParse(item);
    const label = `Flow ${i + 1}`;
    if (!parsed.success) {
      problems.push(`${label} was left out: ${firstIssue(parsed.error)}`);
      continue;
    }
    const { name, graph } = parsed.data;
    // The checks the flows service runs on a saved graph (ids, names, edges, ports, caps,
    // and every text by its kind: no character a preview cannot show).
    const graphProblem = graphProblems(graph)[0];
    if (graphProblem) {
      problems.push(`${label} ("${name}") was left out: ${graphProblem}`);
      continue;
    }
    const missing = agentRefs(graph).find((key) => !prepared.agentIds.has(key));
    if (missing !== undefined) {
      problems.push(
        `${label} ("${name}") was left out: it uses the agent "${missing}", which is not imported.`,
      );
      continue;
    }
    const mapped = mapAgentIds(graph, (key) => prepared.agentIds.get(key) ?? key);
    const same = current.flows.find(
      (f) => fold(f.name) === fold(name) && JSON.stringify(f.graph) === JSON.stringify(mapped),
    );
    if (same) {
      prepared.skippedFlowIds.push(same.id);
      plan.flows.push({ name, action: "skip", finalName: same.name });
      continue;
    }
    const clash = flowNames.has(fold(name));
    const finalName = clash ? importedName(name, flowNames) : name;
    flowNames.add(fold(finalName));
    prepared.flows.push({ name: finalName, graph: mapped });
    plan.flows.push({ name, action: clash ? "rename" : "create", finalName });
  }
  return prepared;
}

// ─── Import ──────────────────────────────────────────────────────────────────────────────

export function importDocument(
  deps: { db: Db; bus: Bus; flows: FlowBundleStore; launch: AgentLaunchStore },
  raw: unknown,
  options: { dryRun: boolean },
): ImportResult {
  const { db } = deps;
  const read = () => ({
    agents: listAgents(db),
    flows: deps.flows.list(),
    argsOf: (agentId: string) => deps.launch.extrasFor(agentId).args,
  });
  if (options.dryRun) {
    const prepared = prepare(raw, read());
    return { applied: false, plan: prepared.plan, agentIds: {}, flowIds: [] };
  }
  const { prepared, flows } = transaction(db, () => {
    const prepared = prepare(raw, read());
    for (const { agent, args } of prepared.agents) {
      insertRow(db, "agents", agentToRow(agent));
      if (args.length > 0) {
        db.query("INSERT INTO agent_launch (agent_id, args, env) VALUES (?1, ?2, '{}')").run(
          agent.id,
          JSON.stringify(args),
        );
      }
    }
    const flows = prepared.flows.map((flow) => deps.flows.insert(flow));
    return { prepared, flows };
  });
  for (const { agent } of prepared.agents) deps.bus.emit("agent.updated", { agent });
  for (const flow of flows) deps.bus.emit("flow.updated", { flow });
  return {
    applied: true,
    plan: prepared.plan,
    // fromEntries defines each key as an own property, `__proto__` included.
    agentIds: Object.fromEntries(prepared.agentIds),
    flowIds: [...flows.map((f) => f.id), ...prepared.skippedFlowIds],
  };
}

/** `GET /api/export` and `POST /api/import`. */
export function bundleRoutes(deps: {
  db: Db;
  bus: Bus;
  flows: FlowBundleStore;
  launch: AgentLaunchStore;
}): RouteModule {
  return [
    { method: "GET", path: "/api/export", handler: () => json(exportDocument(deps)) },
    {
      method: "POST",
      path: "/api/import",
      handler: async ({ req }) => {
        const { document, dryRun } = await readBody(req, importRequestSchema);
        const result = importDocument(deps, document, { dryRun });
        return json(result, dryRun ? 200 : 201);
      },
    },
  ];
}

/** Flows read and written straight from the `flows` table, until the flows service offers a store. */
export function databaseFlowBundleStore(db: Db): FlowBundleStore {
  return {
    list: () => listFlows(db),
    insert({ name, graph }) {
      const now = Date.now();
      const flow: Flow = { id: newId(), name, graph, createdAt: now, updatedAt: now };
      insertRow(db, "flows", flowToRow(flow));
      return flow;
    },
  };
}
