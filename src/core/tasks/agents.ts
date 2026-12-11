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
import { newId } from "@shared/ids";
import { REVISION_CONFLICT, revisionInputSchema } from "@shared/revision";
import type { Bus } from "../bus";
import type { Db } from "../db/db";
import { transaction } from "../db/db";
import { agentToRow, getAgent, getTask, insertRow, listAgents } from "../db/rows";
import { requireRevision } from "../http/revision";
import { HttpError, json, type RouteModule, readBody } from "../http/server";

/** The colour fewest agents wear, in the design system's order. */
function freeColor(agents: Agent[]): AgentColor {
  const uses = (color: AgentColor) => agents.filter((a) => a.color === color).length;
  return agentColorSchema.options.reduce((best, color) =>
    uses(color) < uses(best) ? color : best,
  );
}

/** Names are unique regardless of case (the column is NOCASE). */
function assertNameFree(db: Db, name: string, exceptId: string | null): void {
  const clash = db
    .query<{ id: string }, [string]>("SELECT id FROM agents WHERE name = ?1 COLLATE NOCASE")
    .get(name);
  if (clash && clash.id !== exceptId) {
    throw new HttpError(409, `An agent named "${name}" already exists.`);
  }
}

/** Saves a change to an agent and announces it: every edit goes through here (the Advisor's too). */
export function updateAgent(deps: { db: Db; bus: Bus }, agent: Agent, patch: AgentPatch): Agent {
  const { db, bus } = deps;
  const next = transaction(db, () => {
    const current = getAgent(db, agent.id);
    if (!current) throw new HttpError(404, "No such agent.");
    const { expectedRevision = agent.revision, ...changes } = patch;
    requireRevision(current.revision, expectedRevision);
    if (changes.name !== undefined) assertNameFree(db, changes.name, agent.id);
    const next: Agent = {
      ...current,
      ...changes,
      revision: current.revision + 1,
      updatedAt: Date.now(),
    };
    const row = agentToRow(next);
    db.query<unknown, [Record<string, string | number | null>]>(
      `UPDATE agents SET ${Object.keys(row)
        .filter((column) => column !== "id")
        .map((column) => `${column} = $${column}`)
        .join(", ")} WHERE id = $id`,
    ).run({ ...row });
    return next;
  });
  bus.emit("agent.updated", { agent: next });
  return next;
}

/** `POST /api/agents`; the setup chat creates agents through it too. */
export function createAgent(deps: { db: Db; bus: Bus }, body: NewAgent): Agent {
  const { db, bus } = deps;
  assertNameFree(db, body.name, null);
  const now = Date.now();
  const agent: Agent = {
    ...body,
    id: newId(),
    revision: 0,
    color: body.color ?? freeColor(listAgents(db)),
    createdAt: now,
    updatedAt: now,
  };
  insertRow(db, "agents", agentToRow(agent));
  bus.emit("agent.updated", { agent });
  return agent;
}

export function agentRoutes(deps: { db: Db; bus: Bus }): RouteModule {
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
      handler: async ({ req }) => json(createAgent(deps, await readBody(req, newAgentSchema)), 201),
    },
    {
      method: "PATCH",
      path: "/api/agents/:id",
      handler: async ({ req, params }) => {
        const agent = mustAgent(params.id);
        const patch = await readBody(req, agentPatchSchema);
        if (patch.expectedRevision === undefined) throw new HttpError(409, REVISION_CONFLICT);
        return json(updateAgent(deps, agent, patch));
      },
    },
    {
      method: "DELETE",
      path: "/api/agents/:id",
      handler: async ({ req, params }) => {
        const agent = mustAgent(params.id);
        const { expectedRevision } = req.body
          ? await readBody(req, revisionInputSchema.partial())
          : {};
        if (expectedRevision === undefined) throw new HttpError(409, REVISION_CONFLICT);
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
