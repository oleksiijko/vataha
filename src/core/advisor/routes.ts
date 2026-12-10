// /api/advisor/** (docs/ARCHITECTURE.md, sections 12 and 16).

import { advisorQuerySchema } from "@shared/contracts";
import { json, type RouteModule, readQuery } from "../http/server";
import type { Advisor } from "./advisor";

export function advisorRoutes(deps: { advisor: Advisor }): RouteModule {
  const { advisor } = deps;
  return [
    {
      method: "GET",
      path: "/api/advisor",
      handler: async ({ url }) => {
        const { projectId, days } = readQuery(url, advisorQuerySchema);
        return json(await advisor.view(projectId, days));
      },
    },
    { method: "GET", path: "/api/advisor/agents", handler: () => json(advisor.agentRecords()) },
    {
      method: "POST",
      path: "/api/advisor/tips/:id/apply",
      handler: ({ params }) => json(advisor.apply(params.id ?? "")),
    },
    {
      method: "POST",
      path: "/api/advisor/tips/:id/dismiss",
      handler: async ({ params }) => json(await advisor.dismiss(params.id ?? "")),
    },
  ];
}
