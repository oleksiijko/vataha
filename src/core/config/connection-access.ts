// Which agents get a connection (section 19): `connections.agent_ids`, a list of agent ids or
// NULL for every agent. Sessions without an agent (the setup chat) get only the connections
// open to every agent.

import { type ConnectionAgents, connectionAgentsSchema } from "@shared/config";
import { z } from "zod";
import type { Db } from "../db/db";
import { getAgent } from "../db/rows";
import { HttpError, json, type RouteModule, readBody } from "../http/server";

const idsSchema = z.array(z.string()).nullable();

export interface ConnectionAccess {
  get(connectionId: string): ConnectionAgents;
  set(connectionId: string, agentIds: string[] | null): ConnectionAgents;
  /** Whether the session's agent gets the connection. */
  allows(connectionId: string, sessionId: string): boolean;
}

export function createConnectionAccess(db: Db): ConnectionAccess {
  const read = (connectionId: string): string[] | null | undefined => {
    const row = db
      .query<{ agent_ids: string | null }, [string]>(
        "SELECT agent_ids FROM connections WHERE id = ?1",
      )
      .get(connectionId);
    if (!row) return undefined;
    return row.agent_ids === null ? null : idsSchema.parse(JSON.parse(row.agent_ids));
  };
  const must = (connectionId: string): string[] | null => {
    const ids = read(connectionId);
    if (ids === undefined) throw new HttpError(404, "There is no such connection.");
    return ids;
  };

  return {
    get: (connectionId) => ({ agentIds: must(connectionId) }),
    set(connectionId, agentIds) {
      must(connectionId);
      const unknown = agentIds?.find((id) => !getAgent(db, id));
      if (unknown !== undefined) throw new HttpError(400, `There is no agent ${unknown}.`);
      const unique = agentIds === null ? null : [...new Set(agentIds)];
      db.query("UPDATE connections SET agent_ids = ?2 WHERE id = ?1").run(
        connectionId,
        unique === null ? null : JSON.stringify(unique),
      );
      return { agentIds: unique };
    },
    allows(connectionId, sessionId) {
      try {
        const ids = read(connectionId);
        if (ids === undefined) return false;
        if (ids === null) return true;
        const agentId = db
          .query<{ agent_id: string | null }, [string]>(
            "SELECT agent_id FROM sessions WHERE id = ?1",
          )
          .get(sessionId)?.agent_id;
        return agentId !== null && agentId !== undefined && ids.includes(agentId);
      } catch (error) {
        // Unreadable access settings hand the connection to nobody rather than everybody.
        console.error(
          `[config] the agents of connection ${connectionId} could not be read:`,
          error,
        );
        return false;
      }
    },
  };
}

/** `GET/PUT /api/connections/:id/agents`. */
export function connectionAccessRoutes(deps: { access: ConnectionAccess }): RouteModule {
  const { access } = deps;
  return [
    {
      method: "GET",
      path: "/api/connections/:id/agents",
      handler: ({ params }) => json(access.get(params.id ?? "")),
    },
    {
      method: "PUT",
      path: "/api/connections/:id/agents",
      handler: async ({ req, params }) =>
        json(access.set(params.id ?? "", (await readBody(req, connectionAgentsSchema)).agentIds)),
    },
  ];
}
