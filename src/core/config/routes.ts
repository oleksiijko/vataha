// /api/projects/:id/config, /api/projects/:id/rules and /api/config/reviews (section 19).

import { configDecisionSchema, projectConfigWriteSchema, rulesInputSchema } from "@shared/config";
import { revisionInputSchema } from "@shared/revision";
import { json, type RouteModule, readBody } from "../http/server";
import type { ProjectConfigService } from "./config";

export function configRoutes(deps: { config: ProjectConfigService }): RouteModule {
  const { config } = deps;
  const projectId = (params: Record<string, string>) => params.id ?? "";
  return [
    {
      method: "GET",
      path: "/api/projects/:id/config",
      handler: ({ params }) => json(config.view(projectId(params))),
    },
    {
      method: "PUT",
      path: "/api/projects/:id/config",
      handler: async ({ req, params }) => {
        const { expectedRevision, ...input } = await readBody(req, projectConfigWriteSchema);
        return json(config.putConfig(projectId(params), input, expectedRevision));
      },
    },
    {
      method: "POST",
      path: "/api/projects/:id/config/approve",
      handler: async ({ req, params }) =>
        json(config.decide(projectId(params), await readBody(req, configDecisionSchema))),
    },
    {
      method: "POST",
      path: "/api/projects/:id/config/save",
      handler: async ({ req, params }) =>
        json(
          config.saveToRepository(
            projectId(params),
            (await readBody(req, revisionInputSchema)).expectedRevision,
          ),
        ),
    },
    {
      method: "GET",
      path: "/api/projects/:id/rules",
      handler: ({ params }) => json(config.rulesView(projectId(params))),
    },
    {
      method: "PUT",
      path: "/api/projects/:id/rules",
      handler: async ({ req, params }) => {
        const { rules, expectedRevision } = await readBody(req, rulesInputSchema);
        return json(config.putRules(projectId(params), rules, expectedRevision));
      },
    },
    { method: "GET", path: "/api/config/reviews", handler: () => json(config.reviews()) },
  ];
}
