// /api/projects/** (docs/ARCHITECTURE.md, sections 4 and 12).

import { existsSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, isAbsolute, join } from "node:path";
import {
  type Branches,
  type NewProject,
  newProjectSchema,
  type Project,
  type ProjectPatch,
  projectPatchRequestSchema,
} from "@shared/contracts";
import { newId } from "@shared/ids";
import { NAME_MAX } from "@shared/limits";
import { revisionHeaderSchema } from "@shared/revision";
import type { Bus } from "../bus";
import { type Db, transaction } from "../db/db";
import { requireRevision } from "../db/revision";
import { getProject, getProjectRevision, insertRow, listProjects, projectToRow } from "../db/rows";
import { HttpError, json, type RouteModule, readBody } from "../http/server";
import { isSameOrInside, realPath, samePath } from "../platform/paths";
import { listBranches, repoOf } from "../workspaces/git";

/**
 * An existing directory, with "~/" expanded and symlinks resolved, so one folder is one
 * project. Never Vataha's own data folder or anything in it (another task's worktree).
 */
export function projectFolder(path: string, dataDir: string): string {
  const expanded = /^~[\\/]/.test(path) ? join(homedir(), path.slice(2)) : path;
  if (!isAbsolute(expanded)) throw new HttpError(400, `${expanded} is not an absolute path.`);
  if (!existsSync(expanded)) throw new HttpError(400, `There is no folder at ${expanded}.`);
  const real = realPath(expanded);
  if (!statSync(real).isDirectory())
    throw new HttpError(400, `${expanded} is a file, not a folder.`);
  if (isSameOrInside(real, dataDir)) {
    throw new HttpError(
      400,
      `${expanded} is inside Vataha's data folder, so it cannot be a project.`,
    );
  }
  return real;
}

type ProjectDeps = {
  db: Db;
  bus: Bus;
  dataDir: string;
  /** Section 19: why the setup and check commands cannot be edited now, or null. */
  commandsLocked?: (projectId: string) => string | null;
};

/** The name of the project that already uses this folder, if any. */
export function projectAt(db: Db, folder: string): string | null {
  return listProjects(db).find((p) => samePath(p.path, folder))?.name ?? null;
}

/** `POST /api/projects`; the setup chat adds projects through it too. */
export function createProject(deps: ProjectDeps, body: NewProject): Project {
  const { db, bus, dataDir } = deps;
  const path = projectFolder(body.path, dataDir);
  const taken = projectAt(db, path);
  if (taken !== null) throw new HttpError(409, `This folder is already the project "${taken}".`);
  const project: Project = {
    id: newId(),
    name: body.name ?? ([...basename(path)].slice(0, NAME_MAX).join("") || path),
    path,
    setupCommand: body.setupCommand ?? null,
    checkCommand: body.checkCommand ?? null,
    createdAt: Date.now(),
  };
  insertRow(db, "projects", projectToRow(project));
  bus.emit("project.updated", { project });
  return project;
}

/** `PATCH /api/projects/:id`; throws 404 for an unknown project. */
export function updateProject(deps: ProjectDeps, id: string, patch: ProjectPatch): Project {
  const { db, bus } = deps;
  const project = getProject(db, id);
  if (!project) throw new HttpError(404, "No such project.");
  if (patch.setupCommand !== undefined || patch.checkCommand !== undefined) {
    const locked = deps.commandsLocked?.(project.id) ?? null;
    if (locked) throw new HttpError(409, locked);
  }
  const { expectedRevision, ...changes } = patch;
  const next: Project = { ...project, ...changes };
  transaction(db, () => {
    if (expectedRevision !== undefined) {
      const revision = getProjectRevision(db, id);
      requireRevision(revision, expectedRevision);
    }
    db.query(
      "UPDATE projects SET name = $name, setup_command = $setup_command, check_command = $check_command WHERE id = $id",
    ).run({
      id: next.id,
      name: next.name,
      setup_command: next.setupCommand,
      check_command: next.checkCommand,
    });
  });
  bus.emit("project.updated", { project: next });
  return next;
}

export function projectRoutes(deps: ProjectDeps): RouteModule {
  const { db, bus } = deps;
  const mustProject = (id: string | undefined): Project => {
    const project = id ? getProject(db, id) : null;
    if (!project) throw new HttpError(404, "No such project.");
    return project;
  };

  return [
    { method: "GET", path: "/api/projects", handler: () => json(listProjects(db)) },
    {
      method: "POST",
      path: "/api/projects",
      handler: async ({ req }) =>
        json(createProject(deps, await readBody(req, newProjectSchema)), 201),
    },
    {
      method: "PATCH",
      path: "/api/projects/:id",
      handler: async ({ req, params }) => {
        const id = mustProject(params.id).id;
        return json(updateProject(deps, id, await readBody(req, projectPatchRequestSchema)));
      },
    },
    {
      method: "DELETE",
      path: "/api/projects/:id",
      handler: ({ req, params }) => {
        const project = mustProject(params.id);
        const expected = req.headers.get("If-Match");
        if (expected !== null) {
          const revision = revisionHeaderSchema.safeParse(expected);
          if (!revision.success) throw new HttpError(400, "If-Match must be a revision number.");
          requireRevision(getProjectRevision(db, project.id), revision.data);
        }
        const tasks =
          db
            .query<{ n: number }, [string]>("SELECT COUNT(*) AS n FROM tasks WHERE project_id = ?1")
            .get(project.id)?.n ?? 0;
        if (tasks > 0) {
          throw new HttpError(
            409,
            `${project.name} still has ${tasks} task${tasks === 1 ? "" : "s"}, archived ones included. Delete them first.`,
          );
        }
        db.query("DELETE FROM projects WHERE id = ?1").run(project.id);
        bus.emit("project.removed", { projectId: project.id });
        return new Response(null, { status: 204 });
      },
    },
    {
      method: "GET",
      path: "/api/projects/:id/branches",
      handler: async ({ params }) => {
        const project = mustProject(params.id);
        const repo = await repoOf(project.path);
        const branches: Branches = repo
          ? await listBranches(repo.root)
          : { branches: [], current: null };
        return json(branches);
      },
    },
  ];
}
