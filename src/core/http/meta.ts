import type { Engine, Health, State } from "@shared/contracts";
import pkg from "../../../package.json" with { type: "json" };
import { listAssemblies } from "../assembly/view";
import type { Db } from "../db/db";
import { listAgents, listFlows, listProjects, listRoomsWithMembers, listTasks } from "../db/rows";
import { json, type RouteModule } from "./server";

export const VERSION = pkg.version;

/** GET /api/health (no token) and GET /api/state (everything the UI needs at load). */
export function metaRoutes(deps: {
  db: Db;
  dataDir: string;
  engines: () => Engine[];
}): RouteModule {
  return [
    {
      method: "GET",
      path: "/api/health",
      auth: "none",
      handler: () => json({ name: "vataha", version: VERSION } satisfies Health),
    },
    {
      method: "GET",
      path: "/api/state",
      handler: () =>
        json({
          dataDir: deps.dataDir,
          projects: listProjects(deps.db),
          agents: listAgents(deps.db),
          tasks: listTasks(deps.db, { includeArchived: true }),
          rooms: listRoomsWithMembers(deps.db),
          flows: listFlows(deps.db),
          engines: deps.engines(),
          assemblies: listAssemblies(deps.db),
        } satisfies State),
    },
  ];
}
