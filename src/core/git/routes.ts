// Git and GitHub routes (docs/ARCHITECTURE.md, sections 12 and 21). Task actions answer the
// task as it is afterwards (a refresh adds why GitHub could not be read). No route returns
// the saved GitHub token.

import { githubTokenInputSchema, idSchema, newPullRequestSchema } from "@shared/contracts";
import { HttpError, json, type RouteModule, readBody } from "../http/server";
import type { GitService } from "./service";

export function gitRoutes(deps: { git: GitService }): RouteModule {
  const { git } = deps;
  const taskId = (params: Record<string, string>) => {
    const parsed = idSchema.safeParse(params.id);
    if (!parsed.success) throw new HttpError(404, "No such task.");
    return parsed.data;
  };

  return [
    {
      method: "POST",
      path: "/api/tasks/:id/git/refresh",
      waits: true,
      handler: async ({ params }) => json(await git.refresh(taskId(params))),
    },
    {
      method: "POST",
      path: "/api/tasks/:id/commit",
      handler: async ({ params }) => json(await git.commit(taskId(params))),
    },
    {
      method: "POST",
      path: "/api/tasks/:id/push",
      waits: true,
      handler: async ({ params }) => json(await git.push(taskId(params))),
    },
    {
      method: "GET",
      path: "/api/tasks/:id/pull-request/draft",
      waits: true,
      handler: async ({ params }) => json(await git.draft(taskId(params))),
    },
    {
      method: "POST",
      path: "/api/tasks/:id/pull-request",
      waits: true,
      handler: async ({ req, params }) => {
        const id = taskId(params);
        const input = await readBody(req, newPullRequestSchema);
        return json(await git.openPullRequest(id, input), 201);
      },
    },
    { method: "GET", path: "/api/github", handler: async () => json(await git.auth()) },
    {
      method: "PUT",
      path: "/api/github/token",
      handler: async ({ req }) => {
        const { token } = await readBody(req, githubTokenInputSchema);
        return json(await git.saveToken(token));
      },
    },
    {
      method: "DELETE",
      path: "/api/github/token",
      handler: () => {
        git.forgetToken();
        return new Response(null, { status: 204 });
      },
    },
  ];
}
