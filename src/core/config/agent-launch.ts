// Per-agent engine arguments and environment variables (section 19). Variable values are
// secrets, like a connection's: stored, handed to the engine when its session opens, and never
// returned by the API.

import { type AgentLaunch, type AgentLaunchPatch, agentLaunchPatchSchema } from "@shared/config";
import { AGENT_ENV_MAX } from "@shared/limits";
import { z } from "zod";
import type { Bus } from "../bus";
import { type Db, transaction } from "../db/db";
import { getAgent } from "../db/rows";
import { requireRevision } from "../http/revision";
import { HttpError, json, type RouteModule, readBody } from "../http/server";

const argsSchema = z.array(z.string());
const envSchema = z.record(z.string(), z.string());

export interface LaunchExtras {
  args: string[];
  env: Record<string, string>;
}

export interface AgentLaunchStore {
  /** What the API shows: the arguments and the names of the variables. */
  get(agentId: string): AgentLaunch;
  update(agentId: string, patch: AgentLaunchPatch): AgentLaunch;
  /** What the engine gets; empty for no agent (the setup chat) or nothing stored. */
  extrasFor(agentId: string | null): LaunchExtras;
}

export function createAgentLaunch(db: Db, bus: Bus): AgentLaunchStore {
  const read = (agentId: string): LaunchExtras => {
    const row = db
      .query<{ args: string; env: string }, [string]>(
        "SELECT args, env FROM agent_launch WHERE agent_id = ?1",
      )
      .get(agentId);
    if (!row) return { args: [], env: {} };
    return {
      args: argsSchema.parse(JSON.parse(row.args)),
      env: envSchema.parse(JSON.parse(row.env)),
    };
  };
  const mustAgent = (agentId: string) => {
    const agent = getAgent(db, agentId);
    if (!agent) throw new HttpError(404, "No such agent.");
    return agent;
  };
  const shown = (extras: LaunchExtras, revision: number): AgentLaunch => ({
    revision,
    args: extras.args,
    envKeys: Object.keys(extras.env).sort(),
  });

  return {
    get(agentId) {
      return shown(read(agentId), mustAgent(agentId).revision);
    },
    update(agentId, patch) {
      const saved = transaction(db, () => {
        const agent = mustAgent(agentId);
        requireRevision(agent.revision, patch.expectedRevision);
        const current = read(agentId);
        const env = { ...current.env };
        for (const [key, value] of Object.entries(patch.env ?? {})) {
          if (value === null) delete env[key];
          else env[key] = value;
        }
        if (Object.keys(env).length > AGENT_ENV_MAX) {
          throw new HttpError(400, `An agent can have at most ${AGENT_ENV_MAX} variables.`);
        }
        const next: LaunchExtras = { args: patch.args ?? current.args, env };
        db.query(
          "INSERT INTO agent_launch (agent_id, args, env) VALUES (?1, ?2, ?3) ON CONFLICT (agent_id) DO UPDATE SET args = excluded.args, env = excluded.env",
        ).run(agentId, JSON.stringify(next.args), JSON.stringify(next.env));
        const updated = { ...agent, revision: agent.revision + 1, updatedAt: Date.now() };
        db.query("UPDATE agents SET revision = ?2, updated_at = ?3 WHERE id = ?1").run(
          agentId,
          updated.revision,
          updated.updatedAt,
        );
        return { extras: next, agent: updated };
      });
      bus.emit("agent.updated", { agent: saved.agent });
      return shown(saved.extras, saved.agent.revision);
    },
    extrasFor(agentId) {
      if (agentId === null) return { args: [], env: {} };
      return read(agentId);
    },
  };
}

/** `GET /api/agents/:id/launch` and `PATCH /api/agents/:id/launch`. */
export function agentLaunchRoutes(deps: { launch: AgentLaunchStore }): RouteModule {
  const { launch } = deps;
  return [
    {
      method: "GET",
      path: "/api/agents/:id/launch",
      handler: ({ params }) => json(launch.get(params.id ?? "")),
    },
    {
      method: "PATCH",
      path: "/api/agents/:id/launch",
      handler: async ({ req, params }) =>
        json(launch.update(params.id ?? "", await readBody(req, agentLaunchPatchSchema))),
    },
  ];
}
