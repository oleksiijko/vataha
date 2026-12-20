// Checking and applying a setup plan (docs/ARCHITECTURE.md, sections 8 and 11). Every item
// becomes the body of the HTTP route that does the same thing by hand, is parsed with that
// route's schema and is carried out by the same service the UI uses.

import {
  type Agent,
  type Autonomy,
  type BreakDown,
  type FlowGraph,
  newAgentSchema,
  newConnectionSchema,
  newFlowSchema,
  newProjectSchema,
  newRoomSchema,
  newTaskSchema,
  projectPatchSchema,
  type SetupOperation,
  type SetupResult,
  type SetupTarget,
} from "@shared/contracts";
import { blockAgentIds, mapAgentIds } from "@shared/flow-graph";
import {
  decisionRoom,
  FLOW_TEMPLATES,
  planBuildReview,
  raceTwoModels,
  researchInParallel,
} from "@shared/flow-templates";
import { ID_PATTERN } from "@shared/ids";
import { FLOW_DEFAULT_MAX_STEPS, NAME_MAX } from "@shared/limits";
import { nameIdentity } from "@shared/names";
import { deriveTitle } from "@shared/task-display";
import { z } from "zod";
import type { Bus } from "../bus";
import type { Connections } from "../connections/connections";
import type { Db } from "../db/db";
import {
  getAgent,
  getProject,
  getProjectRevision,
  getSetting,
  getTask,
  listAgents,
} from "../db/rows";
import type { EngineRegistry } from "../engines/types";
import { HttpError } from "../http/server";
import type { Rooms } from "../rooms/rooms";
import { createAgent } from "../tasks/agents";
import { createProject, projectAt, projectFolder, updateProject } from "../tasks/projects";
import { oneLine } from "../tasks/text";
import type { TaskRuntime } from "../tasks/types";

/** A ready-made flow: a function from the agent chosen for each role to a graph (section 10). */
export interface FlowTemplate {
  id: string;
  name: string;
  /** Role keys; each gets one agent. */
  roles: readonly string[];
  build(agents: Readonly<Record<string, string>>): FlowGraph;
}

const roleOf = (agents: Readonly<Record<string, string>>, role: string) => agents[role] ?? "";

/**
 * The ready-made flows the setup chat can fill with one agent per role. "Build, check,
 * approve" is left out: it needs the project's check command, which a role cannot carry.
 */
export const SETUP_FLOW_TEMPLATES: readonly FlowTemplate[] = FLOW_TEMPLATES.flatMap(
  (t): FlowTemplate[] => {
    const build = {
      "decision-room": (a: Readonly<Record<string, string>>) =>
        decisionRoom({
          advocate: roleOf(a, "advocate"),
          skeptic: roleOf(a, "skeptic"),
          moderator: roleOf(a, "moderator"),
        }),
      "plan-build-review": (a: Readonly<Record<string, string>>) =>
        planBuildReview({
          planner: roleOf(a, "planner"),
          builder: roleOf(a, "builder"),
          reviewer: roleOf(a, "reviewer"),
        }),
      "race-two-models": (a: Readonly<Record<string, string>>) =>
        raceTwoModels({ first: roleOf(a, "first"), second: roleOf(a, "second") }),
      "research-in-parallel": (a: Readonly<Record<string, string>>) =>
        researchInParallel({
          researchers: [roleOf(a, "researchers")],
          writer: roleOf(a, "writer"),
        }),
      "build-check-approve": null,
    }[t.id];
    return build ? [{ id: t.id, name: t.name, roles: t.roles, build }] : [];
  },
);

/**
 * What the setup chat needs from the flows service. Without it (null), plans that create a
 * flow, or break a task down to run in order, are refused with a reason.
 */
export interface SetupFlows {
  createFlow(graph: FlowGraph, name: string): Promise<{ id: string }> | { id: string };
  /** A reason the graph cannot run, beyond what its schema checks; null when it can. */
  validateFlowGraph(graph: FlowGraph): string | null;
  templates: readonly FlowTemplate[];
}

export interface PlanDeps {
  db: Db;
  bus: Bus;
  dataDir: string;
  /** Section 19: why a project's commands cannot be changed now (an approved project file). */
  commandsLocked?: (projectId: string) => string | null;
  engines: Pick<EngineRegistry, "get">;
  tasks: Pick<TaskRuntime, "create" | "begin" | "archive">;
  rooms: Pick<Rooms, "createWithMembers">;
  connections: Pick<Connections, "create" | "list">;
  flows: SetupFlows | null;
}

export interface Plan {
  items: SetupOperation[];
  breakDown: BreakDown | null;
}

const NO_FLOWS = "flows cannot be created from this chat yet";

// ─── References between items ────────────────────────────────────────────────────────────

type RefKind = "project" | "agent" | "task";

/** What kind of object each operation makes, for the items that point at it. */
const MAKES: Partial<Record<SetupOperation["op"], RefKind>> = {
  add_project: "project",
  create_agent: "agent",
  create_task: "task",
};

interface Reference {
  kind: RefKind;
  value: string;
  /** Where in the item, for messages. */
  where: string;
}

export function references(item: SetupOperation): Reference[] {
  switch (item.op) {
    case "create_task":
      return [
        { kind: "project", value: item.project, where: "project" },
        ...(item.agent ? [{ kind: "agent" as const, value: item.agent, where: "agent" }] : []),
      ];
    case "set_project_commands":
      return [{ kind: "project", value: item.project, where: "project" }];
    case "create_room":
      return item.tasks.map((value, i) => ({ kind: "task", value, where: `tasks[${i}]` }));
    case "create_flow":
      return [
        ...Object.entries(item.roles ?? {}).map(([role, value]) => ({
          kind: "agent" as const,
          value,
          where: `roles.${role}`,
        })),
        ...(item.graph?.blocks ?? []).flatMap((block) =>
          blockAgentIds(block).map((value) => ({
            kind: "agent" as const,
            value,
            where: `block "${block.id}"`,
          })),
        ),
      ];
    case "add_project":
    case "create_agent":
    case "add_connection":
      return [];
  }
}

// ─── Request bodies ──────────────────────────────────────────────────────────────────────
// Each item as the body its HTTP route takes; `resolve` turns refs into ids.

type Resolve = (value: string) => string;

const projectBody = (item: Extract<SetupOperation, { op: "add_project" }>) => ({
  path: item.path,
  name: item.name,
  setupCommand: item.setupCommand,
  checkCommand: item.checkCommand,
});

/** Only the commands the item names: a key present as undefined would erase the other one. */
const commandsBody = (item: Extract<SetupOperation, { op: "set_project_commands" }>) => ({
  ...(item.setupCommand !== undefined && { setupCommand: item.setupCommand }),
  ...(item.checkCommand !== undefined && { checkCommand: item.checkCommand }),
});

const agentBody = (item: Extract<SetupOperation, { op: "create_agent" }>) => ({
  name: item.name,
  engineId: item.engineId,
  model: item.model,
  engineMode: item.engineMode,
  autonomy: item.autonomy,
  instructions: item.instructions,
  color: item.color,
});

const taskBody = (item: Extract<SetupOperation, { op: "create_task" }>, resolve: Resolve) => ({
  prompt: item.prompt,
  projectId: resolve(item.project),
  agentId: item.agent === undefined ? undefined : resolve(item.agent),
  title: item.title,
  isolation: item.isolation,
  baseRef: item.baseRef,
});

const roomBody = (item: Extract<SetupOperation, { op: "create_room" }>, resolve: Resolve) => ({
  name: item.name,
  taskIds: item.tasks.map(resolve),
});

/** Secret values start empty, and a connection that needs them starts disabled. */
function connectionBody(item: Extract<SetupOperation, { op: "add_connection" }>) {
  const empty = (names: readonly string[]) => Object.fromEntries(names.map((n) => [n, ""]));
  const c = item.connection;
  return c.transport === "stdio"
    ? {
        name: item.name,
        transport: c.transport,
        config: { command: c.command, args: c.args, env: empty(c.envKeys) },
        enabled: c.envKeys.length === 0,
      }
    : {
        name: item.name,
        transport: c.transport,
        config: { url: c.url, headers: empty(c.headerNames) },
        enabled: c.headerNames.length === 0,
      };
}

export function flowGraph(
  item: Extract<SetupOperation, { op: "create_flow" }>,
  resolve: Resolve,
  flows: SetupFlows,
): FlowGraph {
  if (item.graph) return mapAgentIds(item.graph, resolve);
  const template = flows.templates.find((t) => t.id === item.template);
  if (!template) throw new HttpError(400, `There is no flow template "${item.template}".`);
  const roles = item.roles ?? {};
  return template.build(
    Object.fromEntries(template.roles.map((r) => [r, resolve(roles[r] ?? "")])),
  );
}

/** The parts of a break down as one linear flow of agent blocks. */
function linearFlow(items: SetupOperation[], fallbackAgent: string | null): FlowGraph {
  const parts = items.filter((i) => i.op === "create_task");
  return {
    blocks: parts.map((part, i) => ({
      id: `part-${i + 1}`,
      type: "agent",
      name: oneLine(part.title ?? deriveTitle(part.prompt), NAME_MAX) ?? `Part ${i + 1}`,
      position: { x: i * 320, y: 0 },
      agentId: part.agent ?? fallbackAgent ?? "",
      instructions: part.prompt,
      access: "write",
    })),
    edges: parts
      .slice(1)
      .map((_, i) => ({ id: `edge-${i + 1}`, from: `part-${i + 1}`, to: `part-${i + 2}` })),
    startBlockId: parts.length > 0 ? "part-1" : "",
    maxSteps: Math.max(FLOW_DEFAULT_MAX_STEPS, parts.length),
  };
}

// ─── Agents ──────────────────────────────────────────────────────────────────────────────

export interface PlanAgent {
  name: string;
  autonomy: Autonomy;
}

export interface ResolvedPlan {
  plan: Plan;
  /** Who runs each create_task, by its ref. */
  agents: Record<string, PlanAgent>;
  problems: string[];
}

/**
 * Names the agent of every create_task before the user sees the plan: one left out takes the
 * agent of the task being broken down, or else the default agent setting (never "whichever
 * was used last"). The plan is refused when neither exists.
 */
export function resolveAgents(plan: Plan, db: Db): ResolvedPlan {
  const sourceId = plan.breakDown?.taskId ?? null;
  const setting = getSetting(db, "defaultAgentId");
  const fallback = sourceId
    ? (getTask(db, sourceId)?.agentId ?? null)
    : typeof setting === "string" && getAgent(db, setting)
      ? setting
      : null;
  const problems: string[] = [];
  const items = plan.items.map((item, i): SetupOperation => {
    if (item.op !== "create_task" || item.agent !== undefined) return item;
    if (fallback) return { ...item, agent: fallback };
    const why = sourceId ? "the task being broken down has none" : "there is no default agent";
    problems.push(`Name the agent for item ${i + 1} (${item.ref}); ${why}.`);
    return item;
  });
  const planned = new Map(
    items.flatMap((item) => (item.op === "create_agent" ? [[item.ref, item] as const] : [])),
  );
  const agents: Record<string, PlanAgent> = {};
  for (const item of items) {
    if (item.op !== "create_task" || item.agent === undefined) continue;
    const made = planned.get(item.agent);
    const stored = made ? null : getAgent(db, item.agent);
    // "ask" is the default of the agent route.
    if (made) agents[item.ref] = { name: made.name, autonomy: made.autonomy ?? "ask" };
    else if (stored) agents[item.ref] = { name: stored.name, autonomy: stored.autonomy };
  }
  return { plan: { ...plan, items }, agents, problems };
}

// ─── Checking ────────────────────────────────────────────────────────────────────────────

const issuesOf = (error: z.ZodError) =>
  error.issues
    .map((issue) => (issue.path.length > 0 ? `${issue.path.join(".")}: ` : "") + issue.message)
    .join("; ");

/** Stands in for a ref while a body is checked before anything exists. */
const PLACEHOLDER_ID = "000000000000";
const dry: Resolve = (value) => (ID_PATTERN.test(value) ? value : PLACEHOLDER_ID);

function exists(db: Db, kind: RefKind, id: string): boolean {
  if (kind === "project") return getProject(db, id) !== null;
  if (kind === "agent") return getAgent(db, id) !== null;
  const task = getTask(db, id);
  return task !== null && task.archivedAt === null;
}

/**
 * Every reason the plan cannot be applied as it stands, in item order; empty when it can.
 * Checks the same request schemas the HTTP routes use, the references between items, and
 * what is already taken (names, folders). What only applying can tell (git, the flows
 * service) is left to applying.
 */
export function checkPlan(plan: Plan, deps: PlanDeps): string[] {
  const { db } = deps;
  const problems: string[] = [];
  const refs = new Map(plan.items.map((item, i) => [item.ref, i]));
  const agentNames = new Set(listAgents(db).map((a) => nameIdentity(a.name)));
  const connectionNames = new Set(deps.connections.list().map((c) => c.name.toLowerCase()));
  const folders = new Set<string>();

  plan.items.forEach((item, i) => {
    const say = (text: string) => problems.push(`Item ${i + 1} (${item.ref}): ${text}`);
    const parse = (schema: z.ZodType, body: unknown) => {
      const result = schema.safeParse(body);
      if (!result.success) say(issuesOf(result.error));
    };

    for (const ref of references(item)) {
      const at = refs.get(ref.value);
      if (at !== undefined) {
        const target = plan.items[at];
        if (at >= i) {
          say(
            `${ref.where} points at "${ref.value}", which is ${at === i ? "this item" : "a later item"}; an item can only point at earlier ones.`,
          );
        } else if (target && MAKES[target.op] !== ref.kind) {
          say(`${ref.where} must be a ${ref.kind}, but "${ref.value}" is a ${target.op} item.`);
        }
      } else if (!ID_PATTERN.test(ref.value)) {
        say(
          `${ref.where} is "${ref.value}", which is neither the ref of an earlier item nor an id.`,
        );
      } else if (!exists(db, ref.kind, ref.value)) {
        say(`there is no ${ref.kind} with the id "${ref.value}" (${ref.where}).`);
      }
    }

    switch (item.op) {
      case "add_project": {
        parse(newProjectSchema, projectBody(item));
        try {
          const folder = projectFolder(item.path, deps.dataDir);
          const taken = projectAt(db, folder);
          if (taken !== null) say(`${item.path} is already the project "${taken}".`);
          else if (folders.has(folder)) say(`an earlier item adds ${item.path} already.`);
          folders.add(folder);
        } catch (error) {
          say(error instanceof Error ? error.message : String(error));
        }
        break;
      }
      case "set_project_commands":
        parse(projectPatchSchema, commandsBody(item));
        break;
      case "create_agent": {
        parse(newAgentSchema, agentBody(item));
        if (!deps.engines.get(item.engineId)) {
          say(`there is no engine "${item.engineId}"; list_engines shows the engines.`);
        }
        const name = nameIdentity(item.name);
        if (agentNames.has(name)) say(`an agent named "${item.name}" exists already.`);
        agentNames.add(name);
        break;
      }
      case "create_task": {
        parse(newTaskSchema, taskBody(item, dry));
        if (!item.start || item.agent === undefined) break;
        // A start the engine cannot run would only fail after the task exists.
        const at = refs.get(item.agent);
        const made = at === undefined ? undefined : plan.items[at];
        const engineId =
          made?.op === "create_agent" ? made.engineId : getAgent(db, item.agent)?.engineId;
        const engine = engineId ? deps.engines.get(engineId) : null;
        const missing =
          engine?.status?.installed === false
            ? "is not installed"
            : engine?.status?.loggedIn === false
              ? "is not signed in"
              : null;
        if (engine && missing) {
          say(
            `the task cannot start, because its engine ${engine.label} ${missing}; leave out start, or choose another agent.`,
          );
        }
        break;
      }
      case "create_flow": {
        const flows = deps.flows;
        if (!flows) {
          say(`${NO_FLOWS}; leave this item out.`);
          break;
        }
        if (item.template !== undefined) {
          const template = flows.templates.find((t) => t.id === item.template);
          if (!template) {
            say(`there is no flow template "${item.template}"; list_flows shows the templates.`);
            break;
          }
          const given = Object.keys(item.roles ?? {});
          const missing = template.roles.filter((r) => !given.includes(r));
          const unknown = given.filter((r) => !template.roles.includes(r));
          if (missing.length > 0 || unknown.length > 0) {
            say(
              `the template "${template.id}" needs one agent for each of the roles ${template.roles.join(", ")}.`,
            );
            break;
          }
        }
        const body = newFlowSchema.safeParse({
          name: item.name,
          graph: flowGraph(item, dry, flows),
        });
        if (!body.success) say(issuesOf(body.error));
        else {
          const problem = flows.validateFlowGraph(body.data.graph);
          if (problem) say(problem);
        }
        break;
      }
      case "create_room":
        parse(newRoomSchema, roomBody(item, dry));
        break;
      case "add_connection": {
        parse(newConnectionSchema, connectionBody(item));
        const name = item.name.toLowerCase();
        if (connectionNames.has(name)) say(`a connection named "${item.name}" exists already.`);
        connectionNames.add(name);
        break;
      }
    }
  });

  if (plan.breakDown) problems.push(...checkBreakDown(plan, plan.breakDown, deps));
  return problems;
}

function checkBreakDown(plan: Plan, breakDown: BreakDown, deps: PlanDeps): string[] {
  const problems: string[] = [];
  if (plan.items.some((item) => item.op !== "create_task" || item.start)) {
    problems.push("A break down holds only create_task items, none of them started.");
  }
  const source = breakDown.taskId ? getTask(deps.db, breakDown.taskId) : null;
  if (breakDown.taskId && !source)
    problems.push(`There is no task ${breakDown.taskId} to break down.`);
  if (source) {
    if (source.archivedAt !== null) problems.push("The task to break down is archived.");
    else if (source.kind !== "single" || source.parentTaskId !== null) {
      problems.push(
        "Only an ordinary task can be broken down, not a flow card or one of its blocks.",
      );
    } else if (source.status !== "todo") {
      problems.push("Only a task in To do can be broken down; this one has started.");
    }
    plan.items.forEach((item, i) => {
      if (item.op === "create_task" && item.project !== source.projectId) {
        problems.push(
          `Item ${i + 1} (${item.ref}): every part belongs to the task's project ${source.projectId}.`,
        );
      }
    });
  }
  if (breakDown.runInOrder) {
    plan.items.forEach((item, i) => {
      if (item.op === "create_task" && !item.agent && !source?.agentId) {
        problems.push(`Item ${i + 1} (${item.ref}): a part that runs in order needs an agent.`);
      }
    });
    if (!deps.flows) problems.push(`Running the parts in order needs a flow, and ${NO_FLOWS}.`);
    else if (problems.length === 0) {
      const graph = linearFlow(plan.items, source?.agentId ?? null);
      const body = newFlowSchema.safeParse({ name: "Parts", graph });
      const problem = body.success
        ? deps.flows.validateFlowGraph(body.data.graph)
        : issuesOf(body.error);
      if (problem) problems.push(`The parts cannot run in order as a flow: ${problem}`);
    }
  }
  return problems;
}

// ─── Applying ────────────────────────────────────────────────────────────────────────────

export interface Applied {
  /** One per item, in order. */
  results: SetupResult[];
  failed: boolean;
}

interface Done {
  id: string;
  target: SetupTarget;
  status?: "created" | "updated";
  /** Something that went wrong after the object was created. */
  error?: string;
}

/** A message for the user and the agent; unexpected errors are logged and named as such. */
export function failureText(error: unknown): string {
  if (error instanceof HttpError) return error.message;
  if (error instanceof z.ZodError) return issuesOf(error);
  console.error("[setup] unexpected failure:", error);
  return `It failed inside the app${error instanceof Error ? `: ${error.message}` : ""}.`;
}

function requireFlows(deps: PlanDeps): SetupFlows {
  if (!deps.flows) throw new HttpError(409, "Flows cannot be created from this chat yet.");
  return deps.flows;
}

async function createFlow(deps: PlanDeps, name: string, graph: FlowGraph): Promise<string> {
  const flows = requireFlows(deps);
  const body = newFlowSchema.parse({ name, graph });
  const problem = flows.validateFlowGraph(body.graph);
  if (problem) throw new HttpError(400, problem);
  return (await flows.createFlow(body.graph, body.name)).id;
}

async function applyItem(
  item: SetupOperation,
  resolve: Resolve,
  deps: PlanDeps,
  revisions: Map<string, number>,
  approvedAgents: Map<string, Agent>,
): Promise<Done> {
  switch (item.op) {
    case "add_project":
      return {
        id: createProject(deps, newProjectSchema.parse(projectBody(item))).id,
        target: "project",
      };
    case "set_project_commands": {
      const id = resolve(item.project);
      updateProject(
        deps,
        id,
        projectPatchSchema.parse({
          ...commandsBody(item),
          expectedRevision: revisions.get(id) ?? 0,
        }),
      );
      // A later operation may change the same project's other command. Carry only our own write forward.
      revisions.set(id, getProjectRevision(deps.db, id));
      return { id, target: "project", status: "updated" };
    }
    case "create_agent": {
      if (!deps.engines.get(item.engineId)) {
        throw new HttpError(400, `There is no engine "${item.engineId}".`);
      }
      const agent = createAgent(deps, newAgentSchema.parse(agentBody(item)));
      approvedAgents.set(agent.id, agent);
      return { id: agent.id, target: "agent" };
    }
    case "create_task": {
      const task = await deps.tasks.create(newTaskSchema.parse(taskBody(item, resolve)));
      if (!item.start) return { id: task.id, target: "task" };
      try {
        // A start that fails later is recorded on the task, which is what the board shows.
        const agent = task.agentId ? approvedAgents.get(task.agentId) : undefined;
        if (!agent)
          throw new HttpError(
            409,
            "The approved agent configuration is missing. Ask for a new plan.",
          );
        deps.tasks.begin(task.id, { agent }).done.catch(() => {});
        return { id: task.id, target: "task" };
      } catch (error) {
        return {
          id: task.id,
          target: "task",
          error: `Created, but it did not start: ${failureText(error)}`,
        };
      }
    }
    case "create_flow":
      return {
        id: await createFlow(deps, item.name, flowGraph(item, resolve, requireFlows(deps))),
        target: "flow",
      };
    case "create_room":
      return {
        id: deps.rooms.createWithMembers(newRoomSchema.parse(roomBody(item, resolve))).id,
        target: "room",
      };
    case "add_connection":
      return {
        id: deps.connections.create(newConnectionSchema.parse(connectionBody(item))).id,
        target: "connection",
      };
  }
}

/**
 * Carries the items out in order and stops at the first failure: the items before it stay,
 * the ones after it are skipped. Never throws; every failure is in the results.
 */
export async function applyPlan(
  plan: Plan,
  deps: PlanDeps,
  flowName: string,
  /** Called after each item with the results so far, so a stop part way leaves a record. */
  onResult: (results: SetupResult[]) => void = () => {},
  revisions: Map<string, number> = new Map(),
  approvedAgents: Map<string, Agent> = new Map(),
): Promise<Applied> {
  const results: SetupResult[] = [];
  const result = (item: SetupOperation, fields: Partial<SetupResult>): SetupResult => ({
    ref: item.ref,
    op: item.op,
    status: "skipped",
    id: null,
    target: null,
    error: null,
    ...fields,
  });

  if (plan.breakDown?.runInOrder) {
    // The parts become one flow; each part's result points at it.
    const source = plan.breakDown.taskId ? getTask(deps.db, plan.breakDown.taskId) : null;
    try {
      const id = await createFlow(deps, flowName, linearFlow(plan.items, source?.agentId ?? null));
      return {
        results: plan.items.map((item) => result(item, { status: "created", id, target: "flow" })),
        failed: false,
      };
    } catch (error) {
      const message = failureText(error);
      return {
        results: plan.items.map((item, i) =>
          result(item, i === 0 ? { status: "failed", error: message } : {}),
        ),
        failed: true,
      };
    }
  }

  const created = new Map<string, string>();
  // Checked before applying: a ref names an earlier item, anything else is an id.
  const resolve: Resolve = (value) => created.get(value) ?? value;
  let failed = false;
  for (const item of plan.items) {
    if (failed) {
      results.push(result(item, {}));
      continue;
    }
    try {
      const done = await applyItem(item, resolve, deps, revisions, approvedAgents);
      created.set(item.ref, done.id);
      results.push(
        result(item, {
          status: done.status ?? "created",
          id: done.id,
          target: done.target,
          error: done.error ?? null,
        }),
      );
    } catch (error) {
      failed = true;
      results.push(result(item, { status: "failed", error: failureText(error) }));
    }
    onResult([...results]);
  }
  return { results, failed };
}
