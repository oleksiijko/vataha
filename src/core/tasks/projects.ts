// /api/projects/** (docs/ARCHITECTURE.md, sections 4 and 12).

import { realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, isAbsolute, join, sep } from "node:path";
import {
  type Branches,
  newProjectSchema,
  type Project,
  projectPatchSchema,
} from "@shared/contracts";
import { newId } from "@shared/ids";
import { NAME_MAX } from "@shared/limits";
import type { Bus } from "../bus";
import type { Db } from "../db/db";
import { getProject, insertRow, listProjects, projectToRow } from "../db/rows";
import { HttpError, json, type RouteModule, readBody } from "../http/server";
import { listBranches, repoOf } from "../workspaces/git";

/**
 * An existing directory, with "~/" expanded and symlinks resolved, so one folder is one
 * project. Never Vataha's own data folder or anything in it (another task's worktree).
 */
function projectFolder(path: string, dataDir: string): string {
  const expanded = /^~[\\/]/.test(path) ? join(homedir(), path.slice(2)) : path;
  if (!isAbsolute(expanded)) throw new HttpError(400, `${expanded} is not an absolute path.`);
  let real: string;
  try {
    real = realpathSync(expanded);
  } catch {
    throw new HttpError(400, `There is no folder at ${expanded}.`);
  }
  if (!statSync(real).isDirectory())
    throw new HttpError(400, `${expanded} is a file, not a folder.`);
  const data = realpathSync(dataDir);
  if (real === data || real.startsWith(data.endsWith(sep) ? data : data + sep)) {
    throw new HttpError(
      400,
      `${expanded} is inside Vataha's data folder, so it cannot be a project.`,
    );
  }
  return real;
}

export function projectRoutes(deps: {
  db: Db;
  bus: Bus;
  dataDir: string;
  /** Section 19: why the setup and check commands cannot be edited here now, or null. */
  commandsLocked?: (projectId: string) => string | null;
}): RouteModule {
  const { db, bus, dataDir } = deps;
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
      handler: async ({ req }) => {
        const body = await readBody(req, newProjectSchema);
        const path = projectFolder(body.path, dataDir);
        const taken = db
          .query<{ name: string }, [string]>("SELECT name FROM projects WHERE path = ?1")
          .get(path);
        if (taken) throw new HttpError(409, `This folder is already the project "${taken.name}".`);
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
        return json(project, 201);
      },
    },
    {
      method: "PATCH",
      path: "/api/projects/:id",
      handler: async ({ req, params }) => {
        const project = mustProject(params.id);
        const patch = await readBody(req, projectPatchSchema);
        if (patch.setupCommand !== undefined || patch.checkCommand !== undefined) {
          const locked = deps.commandsLocked?.(project.id) ?? null;
          if (locked) throw new HttpError(409, locked);
        }
        const next: Project = { ...project, ...patch };
        db.query(
          "UPDATE projects SET name = $name, setup_command = $setup_command, check_command = $check_command WHERE id = $id",
        ).run({
          id: next.id,
          name: next.name,
          setup_command: next.setupCommand,
          check_command: next.checkCommand,
        });
        bus.emit("project.updated", { project: next });
        return json(next);
      },
    },
    {
      method: "DELETE",
      path: "/api/projects/:id",
      handler: ({ params }) => {
        const project = mustProject(params.id);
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
