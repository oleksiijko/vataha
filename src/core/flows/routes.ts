import {
  approveGateSchema,
  finishInputSchema,
  flowPatchSchema,
  flowReplayQuerySchema,
  flowRunListQuerySchema,
  idSchema,
  newFlowSchema,
  pickFlowSchema,
  runFlowSchema,
} from "@shared/contracts";
import { revisionInputSchema } from "@shared/revision";
import {
  HttpError,
  json,
  type RouteContext,
  type RouteModule,
  readBody,
  readQuery,
} from "../http/server";
import { defineTool, type McpToolRegistry, ToolError } from "../mcp/server";
import type { FlowRunner } from "./runner";
import type { FlowStore } from "./store";

function idParam(ctx: RouteContext, what: string): string {
  const id = idSchema.safeParse(ctx.params.id);
  if (!id.success) throw new HttpError(404, `There is no such ${what}. It may have been deleted.`);
  return id.data;
}

const flowId = (ctx: RouteContext) => idParam(ctx, "flow");
const runId = (ctx: RouteContext) => idParam(ctx, "flow run");

/** The Flows routes of section 12 and the replay of section 17. */
export function flowRoutes(deps: { store: FlowStore; runner: FlowRunner }): RouteModule {
  const { store, runner } = deps;
  return [
    { method: "GET", path: "/api/flows", handler: () => json(store.list()) },
    {
      method: "POST",
      path: "/api/flows",
      handler: async ({ req }) => {
        const { name, graph } = await readBody(req, newFlowSchema);
        return json(store.createFlow(graph, name), 201);
      },
    },
    {
      method: "PATCH",
      path: "/api/flows/:id",
      handler: async (ctx) => {
        const id = flowId(ctx);
        return json(store.update(id, await readBody(ctx.req, flowPatchSchema)));
      },
    },
    {
      method: "DELETE",
      path: "/api/flows/:id",
      handler: async (ctx) => {
        const id = flowId(ctx);
        const { expectedRevision } = await readBody(ctx.req, revisionInputSchema);
        store.remove(id, expectedRevision);
        return new Response(null, { status: 204 });
      },
    },
    {
      method: "POST",
      path: "/api/flows/:id/run",
      waits: true,
      handler: async (ctx) => {
        const id = flowId(ctx);
        return json(await runner.run(id, await readBody(ctx.req, runFlowSchema)), 201);
      },
    },
    {
      method: "GET",
      path: "/api/flow-runs",
      handler: (ctx) => json(runner.list(readQuery(ctx.url, flowRunListQuerySchema))),
    },
    { method: "GET", path: "/api/flow-runs/:id", handler: (ctx) => json(runner.view(runId(ctx))) },
    {
      method: "GET",
      path: "/api/flow-runs/:id/replay",
      handler: (ctx) => json(runner.replay(runId(ctx), readQuery(ctx.url, flowReplayQuerySchema))),
    },
    {
      method: "POST",
      path: "/api/flow-runs/:id/approve",
      waits: true,
      handler: async (ctx) => {
        const id = runId(ctx);
        const input = await readBody(ctx.req, approveGateSchema);
        return json(await runner.approve(id, input));
      },
    },
    {
      method: "POST",
      path: "/api/flow-runs/:id/retry",
      waits: true,
      handler: async (ctx) => {
        const id = runId(ctx);
        const { expectedRevision } = await readBody(ctx.req, revisionInputSchema);
        return json(await runner.retry(id, expectedRevision));
      },
    },
    {
      method: "POST",
      path: "/api/flow-runs/:id/skip",
      waits: true,
      handler: async (ctx) => {
        const id = runId(ctx);
        const { expectedRevision } = await readBody(ctx.req, revisionInputSchema);
        return json(await runner.skip(id, expectedRevision));
      },
    },
    {
      method: "POST",
      path: "/api/flow-runs/:id/stop",
      waits: true,
      handler: async (ctx) => {
        const id = runId(ctx);
        const { expectedRevision } = await readBody(ctx.req, revisionInputSchema);
        return json(await runner.stop(id, expectedRevision));
      },
    },
    {
      method: "POST",
      path: "/api/flow-runs/:id/pick",
      waits: true,
      handler: async (ctx) => {
        const id = runId(ctx);
        return json(await runner.pick(id, await readBody(ctx.req, pickFlowSchema)));
      },
    },
  ];
}

/** The `finish` crew tool, listed only in the sessions of a flow's block tasks. */
export function registerFlowTools(registry: McpToolRegistry, runner: FlowRunner): void {
  registry.add(
    "crew",
    defineTool({
      name: "finish",
      description:
        "Report your result for this step of the flow, then end your turn. summary says what you did and what the next step needs to know; outcome is a short word the flow can branch on; next chooses where the flow goes when the step has several ways on; verdict is a critic's approve or object; data is a flat JSON object of values the flow can check. Calling it again replaces the earlier result.",
      input: finishInputSchema,
      listed: ({ task }) => task?.flowBlockId != null,
      run(input, ctx) {
        if (!ctx.task) throw new ToolError("finish works only in a step of a flow.");
        return runner.recordFinish(ctx.task.id, input);
      },
    }),
  );
}
