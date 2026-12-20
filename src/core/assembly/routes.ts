import {
  adoptAssemblyBranchSchema,
  approveAssemblyPartSchema,
  assemblyPartPatchSchema,
  assemblyPatchSchema,
  finishAssemblySchema,
  idSchema,
  landingsQuerySchema,
  newAssemblySchema,
  updateAssemblyBaseSchema,
} from "@shared/contracts";
import { revisionInputSchema } from "@shared/revision";
import type { Db } from "../db/db";
import { pageLandings } from "../db/rows";
import {
  HttpError,
  json,
  type RouteContext,
  type RouteModule,
  readBody,
  readQuery,
} from "../http/server";
import type { AssemblyService } from "./service";
import { listAssemblies } from "./view";

function id(value: string | undefined): string {
  const parsed = idSchema.safeParse(value);
  if (!parsed.success) throw new HttpError(404, "No such assembly or part.");
  return parsed.data;
}

export function assemblyRoutes({
  db,
  assemblies,
}: {
  db: Db;
  assemblies: AssemblyService;
}): RouteModule {
  const partActions = {
    land: assemblies.land,
    reland: assemblies.reland,
    "start-anyway": assemblies.startAnyway,
  };
  return [
    { method: "GET", path: "/api/assemblies", handler: () => json(listAssemblies(db)) },
    {
      method: "POST",
      path: "/api/assemblies",
      waits: true,
      handler: async ({ req }) =>
        json(await assemblies.create(await readBody(req, newAssemblySchema)), 201),
    },
    {
      method: "GET",
      path: "/api/assemblies/:id",
      handler: ({ params }) => json(assemblies.get(id(params.id))),
    },
    {
      method: "PATCH",
      path: "/api/assemblies/:id",
      waits: true,
      handler: async ({ req, params }) =>
        json(await assemblies.update(id(params.id), await readBody(req, assemblyPatchSchema))),
    },
    {
      method: "GET",
      path: "/api/assemblies/:id/landings",
      handler: ({ params, url }) => {
        const assemblyId = id(params.id);
        assemblies.get(assemblyId);
        return json(pageLandings(db, assemblyId, readQuery(url, landingsQuerySchema)));
      },
    },
    {
      method: "POST",
      path: "/api/assemblies/:id/update-base",
      waits: true,
      handler: async ({ req, params }) =>
        json(
          await assemblies.updateBase(id(params.id), await readBody(req, updateAssemblyBaseSchema)),
        ),
    },
    {
      method: "GET",
      path: "/api/assemblies/:id/finish",
      waits: true,
      handler: async ({ params }) => json(await assemblies.finishPreview(id(params.id))),
    },
    {
      method: "POST",
      path: "/api/assemblies/:id/finish",
      waits: true,
      handler: async ({ req, params }) =>
        json(await assemblies.finish(id(params.id), await readBody(req, finishAssemblySchema))),
    },
    {
      method: "POST",
      path: "/api/assemblies/:id/parts/:partId/approve",
      waits: true,
      handler: async ({ req, params }) =>
        json(
          await assemblies.approve(
            id(params.id),
            id(params.partId),
            await readBody(req, approveAssemblyPartSchema),
          ),
        ),
    },
    {
      method: "PATCH",
      path: "/api/assemblies/:id/parts/:partId",
      handler: async ({ req, params }) =>
        json(
          await assemblies.updatePart(
            id(params.id),
            id(params.partId),
            await readBody(req, assemblyPartPatchSchema),
          ),
        ),
    },
    {
      method: "POST",
      path: "/api/assemblies/:id/parts/:partId/exclude",
      waits: true,
      handler: async ({ req, params }) =>
        json(
          await assemblies.exclude(
            id(params.id),
            id(params.partId),
            await readBody(req, revisionInputSchema),
          ),
        ),
    },
    {
      method: "GET",
      path: "/api/assemblies/:id/parts/:partId/adopt-branch",
      waits: true,
      handler: async ({ params }) =>
        json(await assemblies.previewAdoptBranch(id(params.id), id(params.partId))),
    },
    {
      method: "POST",
      path: "/api/assemblies/:id/parts/:partId/adopt-branch",
      waits: true,
      handler: async ({ req, params }) =>
        json(
          await assemblies.adoptBranch(
            id(params.id),
            id(params.partId),
            await readBody(req, adoptAssemblyBranchSchema),
          ),
        ),
    },
    ...Object.entries(partActions).map(([action, run]) => ({
      method: "POST" as const,
      path: `/api/assemblies/:id/parts/:partId/${action}`,
      waits: true as const,
      handler: async ({ req, params }: RouteContext) =>
        json(
          await run(
            id(params.id),
            id(params.partId),
            await readBody(req, updateAssemblyBaseSchema),
          ),
        ),
    })),
  ];
}
