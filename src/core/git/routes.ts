import { hostingForgetSchema, hostingSaveSchema } from "@shared/git-hosting";
import { importIssueSchema } from "@shared/issue";
import { pullReplySchema } from "@shared/pull-feedback";
import { revisionInputSchema } from "@shared/revision";
import type { Db } from "../db/db";
import { hostingConnections } from "./connections";
// Git and GitHub routes (docs/ARCHITECTURE.md, sections 12 and 21). Task actions answer the
// task as it is afterwards (a refresh adds why GitHub could not be read). No route returns
// the saved GitHub token.

import { githubTokenInputSchema, idSchema, newPullRequestSchema } from "@shared/contracts";
import { HttpError, json, type RouteModule, readBody } from "../http/server";
import type { GitService } from "./service";

export function gitRoutes(deps: { git: GitService; db: Db }): RouteModule {
  const { git } = deps;
  const taskId = (params: Record<string, string>) => {
    const parsed = idSchema.safeParse(params.id);
    if (!parsed.success) throw new HttpError(404, "No such task.");
    return parsed.data;
  };

  const connections = hostingConnections(deps.db);
  return [
    { method: "GET", path: "/api/git-hosting", handler: () => json(connections.list()) },
    {
      method: "PUT",
      path: "/api/git-hosting",
      handler: async ({ req }) => {
        const saved = connections.save(await readBody(req, hostingSaveSchema));
        git.credentialsChanged();
        return json(saved);
      },
    },
    {
      method: "DELETE",
      path: "/api/git-hosting",
      handler: async ({ req }) => {
        const input = await readBody(req, hostingForgetSchema);
        return json(connections.forget(input.host, input.expectedRevision));
      },
    },
    {
      method: "POST",
      path: "/api/issues/import",
      waits: true,
      handler: async ({ req }) => {
        const input = await readBody(req, importIssueSchema);
        return json(await git.importIssue(input.projectId, input.url, input.expectedRevision), 201);
      },
    },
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
      path: "/api/tasks/:id/pull-request/feedback",
      waits: true,
      handler: async ({ params, req }) =>
        Response.json(await git.feedback(taskId(params), req.signal), {
          headers: { "Cache-Control": "no-store" },
        }),
    },
    {
      method: "POST",
      path: "/api/tasks/:id/pull-request/reply",
      waits: true,
      handler: async ({ req, params }) => {
        const id = taskId(params);
        const input = await readBody(req, pullReplySchema);
        return json(await git.reply(id, input, req.signal), 201);
      },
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
        const { token, expectedRevision } = await readBody(req, githubTokenInputSchema);
        return json(await git.saveToken(token, expectedRevision));
      },
    },
    {
      method: "DELETE",
      path: "/api/github/token",
      handler: async ({ req }) => {
        const { expectedRevision } = await readBody(req, revisionInputSchema);
        git.forgetToken(expectedRevision);
        return new Response(null, { status: 204 });
      },
    },
  ];
}
