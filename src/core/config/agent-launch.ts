// Per-agent engine arguments and environment variables (section 19). Variable values are
// secrets, like a connection's: stored, handed to the engine when its session opens, and never
// returned by the API.

import { type AgentLaunch, type AgentLaunchPatch, agentLaunchPatchSchema } from "@shared/config";
import { AGENT_ENV_MAX } from "@shared/limits";
import { z } from "zod";
import type { Db } from "../db/db";
import { getAgent } from "../db/rows";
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

export function createAgentLaunch(db: Db): AgentLaunchStore {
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
    if (!getAgent(db, agentId)) throw new HttpError(404, "No such agent.");
  };
  const shown = (extras: LaunchExtras): AgentLaunch => ({
    args: extras.args,
    envKeys: Object.keys(extras.env).sort(),
  });

  return {
    get(agentId) {
      mustAgent(agentId);
      return shown(read(agentId));
    },
    update(agentId, patch) {
      mustAgent(agentId);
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
      return shown(next);
    },
    extrasFor(agentId) {
      if (agentId === null) return { args: [], env: {} };
      try {
        return read(agentId);
      } catch (error) {
        // A broken row must not keep the engine from starting; it starts without extras.
        console.error(`[config] the launch settings of agent ${agentId} could not be read:`, error);
        return { args: [], env: {} };
      }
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
