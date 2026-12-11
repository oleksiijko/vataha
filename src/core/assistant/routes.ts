// /api/setup/** and break down (docs/ARCHITECTURE.md, sections 11 and 12).

import {
  itemsQuerySchema,
  OK,
  type ProposalOutcome,
  proposalAnswerSchema,
  sendMessageSchema,
} from "@shared/contracts";
import { HttpError, json, type RouteModule, readBody, readQuery } from "../http/server";
import type { SetupService } from "./setup";

export function setupRoutes(deps: { setup: SetupService }): RouteModule {
  const { setup } = deps;
  return [
    { method: "GET", path: "/api/setup/proposals", handler: () => json(setup.activeProposals()) },
    {
      method: "GET",
      path: "/api/setup",
      handler: ({ url }) => json(setup.view(readQuery(url, itemsQuerySchema))),
    },
    {
      method: "POST",
      path: "/api/setup/send",
      // The first message picks the engine, which may have to be detected first.
      waits: true,
      handler: async ({ req }) =>
        json(await setup.send((await readBody(req, sendMessageSchema)).text)),
    },
    {
      method: "POST",
      path: "/api/setup/reset",
      // Stopping the engine can take a while.
      waits: true,
      handler: async () => json(await setup.reset()),
    },
    {
      method: "POST",
      path: "/api/setup/proposals/:id/answer",
      // Applying creates tasks, which may need git.
      waits: true,
      handler: async ({ req, params }) => {
        const answer = await readBody(req, proposalAnswerSchema);
        const outcome: ProposalOutcome = {
          ...OK,
          proposal: await setup.answer(params.id ?? "", answer),
        };
        return json(outcome);
      },
    },
    {
      method: "POST",
      path: "/api/tasks/:id/break-down",
      waits: true,
      handler: async ({ params }) => json(await setup.breakDown(params.id ?? "")),
    },
    {
      method: "GET",
      path: "/api/tasks/:id/break-down",
      handler: ({ params }) => {
        const link = setup.breakDownLink(params.id ?? "");
        if (!link) throw new HttpError(404, "This task was not broken down.");
        return json(link);
      },
    },
  ];
}
