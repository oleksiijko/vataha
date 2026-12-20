// /api/agents/** (docs/ARCHITECTURE.md, sections 4 and 12).

import {
  type Agent,
  type AgentColor,
  type AgentPatch,
  agentColorSchema,
  agentPatchSchema,
  type NewAgent,
  newAgentSchema,
} from "@shared/contracts";
import { supportsWorkspaceEdits } from "@shared/engine-kind";
import { newId } from "@shared/ids";
import { nameIdentity } from "@shared/names";
import { revisionInputSchema } from "@shared/revision";
import type { Bus } from "../bus";
import { type Db, transaction } from "../db/db";
import { requireRevision } from "../db/revision";
import { agentToRow, getAgent, getTask, insertRow, listAgents } from "../db/rows";
import type { EngineRegistry } from "../engines/types";
import { HttpError, json, type RouteModule, readBody } from "../http/server";

/** The colour fewest agents wear, in the design system's order. */
function freeColor(agents: Agent[]): AgentColor {
  const uses = (color: AgentColor) => agents.filter((a) => a.color === color).length;
  return agentColorSchema.options.reduce((best, color) =>
    uses(color) < uses(best) ? color : best,
  );
}

/** Match the import planner and the editor, including canonical Unicode equivalents. */
function assertNameFree(db: Db, name: string, exceptId: string | null): void {
  const clash = listAgents(db).find((agent) => nameIdentity(agent.name) === nameIdentity(name));
  if (clash && clash.id !== exceptId) {
    throw new HttpError(409, `An agent named "${name}" already exists.`);
  }
}

function requireEngine(engines: Pick<EngineRegistry, "get"> | undefined, agent: Agent): void {
  const engine = engines?.get(agent.engineId);
  if (!engine) {
    throw new HttpError(
      400,
      "Choose an available engine or account in Settings → Engines, then try again.",
    );
  }
  if (agent.autonomy === "workspace" && !supportsWorkspaceEdits(engine)) {
    throw new HttpError(
      400,
      "Edit workspace requires the Codex command line. Choose another autonomy setting.",
    );
  }
}

/** Saves a change to an agent and announces it: every edit goes through here (the Advisor's too). */
export function updateAgent(
  deps: { db: Db; bus: Bus; engines?: Pick<EngineRegistry, "get"> },
  agent: Agent,
  patch: AgentPatch,
): Agent {
  const { db, bus } = deps;
  const next = transaction(db, () => {
    const current = getAgent(db, agent.id);
    if (!current) throw new HttpError(404, "No such agent.");
    requireRevision(current.revision, patch.expectedRevision);
    if (patch.name !== undefined) assertNameFree(db, patch.name, agent.id);
    const { expectedRevision: _revision, ...fields } = patch;
    const updated: Agent = {
      ...current,
      ...fields,
      revision: current.revision + 1,
      updatedAt: Date.now(),
    };
    if (patch.engineId !== undefined || updated.autonomy === "workspace") {
      requireEngine(deps.engines, updated);
    }
    const row = agentToRow(updated);
    db.query<unknown, [Record<string, string | number | null>]>(
      `UPDATE agents SET ${Object.keys(row)
        .filter((c) => c !== "id")
        .map((c) => `${c} = $${c}`)
        .join(", ")} WHERE id = $id`,
    ).run({ ...row });
    return updated;
  });
  bus.emit("agent.updated", { agent: next });
  return next;
}

/** `POST /api/agents`; the setup chat creates agents through it too. */
export function createAgent(
  deps: { db: Db; bus: Bus; engines: Pick<EngineRegistry, "get"> },
  body: NewAgent,
): Agent {
  const { db, bus } = deps;
  const now = Date.now();
  const agent: Agent = {
    ...body,
    id: newId(),
    revision: 0,
    color: body.color ?? freeColor(listAgents(db)),
    createdAt: now,
    updatedAt: now,
  };
  // No await between validation and the write: account deletion uses the same core/database.
  transaction(db, () => {
    requireEngine(deps.engines, agent);
    assertNameFree(db, body.name, null);
    insertRow(db, "agents", agentToRow(agent));
  });
  bus.emit("agent.updated", { agent });
  return agent;
}

export function agentRoutes(deps: { db: Db; bus: Bus; engines: EngineRegistry }): RouteModule {
  const { db, bus } = deps;
  const mustAgent = (id: string | undefined): Agent => {
    const agent = id ? getAgent(db, id) : null;
    if (!agent) throw new HttpError(404, "No such agent.");
    return agent;
  };

  return [
    { method: "GET", path: "/api/agents", handler: () => json(listAgents(db)) },
    {
      method: "POST",
      path: "/api/agents",
      handler: async ({ req }) => {
        const body = await readBody(req, newAgentSchema);
        return json(createAgent(deps, body), 201);
      },
    },
    {
      method: "PATCH",
      path: "/api/agents/:id",
      handler: async ({ req, params }) => {
        const agent = mustAgent(params.id);
        const patch = await readBody(req, agentPatchSchema);
        return json(updateAgent(deps, agent, patch));
      },
    },
    {
      method: "DELETE",
      path: "/api/agents/:id",
      handler: async ({ req, params }) => {
        const agent = mustAgent(params.id);
        const { expectedRevision } = await readBody(req, revisionInputSchema);
        const taskIds = db
          .query<{ id: string }, [string]>("SELECT id FROM tasks WHERE agent_id = ?1")
          .all(agent.id)
          .map((r) => r.id);
        // The tasks keep their history; the foreign key clears their agent.
        transaction(db, () => {
          requireRevision(mustAgent(agent.id).revision, expectedRevision);
          db.query("DELETE FROM agents WHERE id = ?1").run(agent.id);
        });
        db.query("DELETE FROM settings WHERE key = 'defaultAgentId' AND value = ?1").run(
          JSON.stringify(agent.id),
        );
        bus.emit("agent.removed", { agentId: agent.id });
        for (const id of taskIds) {
          const task = getTask(db, id);
          if (task) bus.emit("task.updated", { task });
        }
        return new Response(null, { status: 204 });
      },
    },
  ];
}
