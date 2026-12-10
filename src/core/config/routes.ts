// /api/projects/:id/config, /api/projects/:id/rules and /api/config/reviews (section 19).

import { configDecisionSchema, projectConfigInputSchema, rulesInputSchema } from "@shared/config";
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
      handler: async ({ req, params }) =>
        json(config.putConfig(projectId(params), await readBody(req, projectConfigInputSchema))),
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
      handler: ({ params }) => json(config.saveToRepository(projectId(params))),
    },
    {
      method: "GET",
      path: "/api/projects/:id/rules",
      handler: ({ params }) => json(config.rulesView(projectId(params))),
    },
    {
      method: "PUT",
      path: "/api/projects/:id/rules",
      handler: async ({ req, params }) =>
        json(config.putRules(projectId(params), (await readBody(req, rulesInputSchema)).rules)),
    },
    { method: "GET", path: "/api/config/reviews", handler: () => json(config.reviews()) },
  ];
}
