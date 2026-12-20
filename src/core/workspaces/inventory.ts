import { existsSync } from "node:fs";
import { lstat, readdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { type Worktree, worktreeActionSchema } from "@shared/worktrees";
import type { Db } from "../db/db";
import { requireRevision } from "../db/revision";
import { getProject, getProjectRevision, listProjects, listTasks } from "../db/rows";
import { HttpError, json, type RouteModule, readBody } from "../http/server";
import { isInside, pathKey, realPath, samePath } from "../platform/paths";
import { resolveExecutable } from "../platform/process";
import { commonGitDirectory, gitOk, headOf, listWorktrees, repoOf } from "./git";

/** Count files without following symlinks into another folder. */
async function folderSize(path: string): Promise<number> {
  const stat = await lstat(path);
  if (!stat.isDirectory() || stat.isSymbolicLink()) return stat.size;
  let size = 0;
  for (const entry of await readdir(path)) {
    if (entry !== ".git") size += await folderSize(join(path, entry));
  }
  return size;
}

export function worktreeRoutes(db: Db, dataDir: string): RouteModule {
  const ownedRoot = join(dataDir, "worktrees");
  async function inventory(includeSize = true): Promise<Worktree[]> {
    const rows: Worktree[] = [];
    const seen = new Set<string>();
    const tasks = listTasks(db, { includeArchived: true });
    for (const project of listProjects(db)) {
      const repo = await repoOf(project.path);
      if (!repo) continue;
      const repository = pathKey(await commonGitDirectory(repo.root));
      if (seen.has(repository)) continue;
      seen.add(repository);
      const registered = await listWorktrees(repo.root);
      for (const [index, entry] of registered.entries()) {
        const task = tasks.find(
          (task) => task.worktreePath && samePath(task.worktreePath, entry.path),
        );
        const owned =
          isInside(realPath(entry.path), ownedRoot) && samePath(dirname(entry.path), ownedRoot);
        const missing = !existsSync(entry.path);
        let size: number | null = null;
        let problem: string | null = null;
        let head: string | null = null;
        try {
          if (!missing) {
            if (includeSize) size = await folderSize(entry.path);
            head = await headOf(entry.path);
          }
        } catch {
          problem = "Could not read this worktree. Check its folder permissions and refresh.";
        }
        rows.push({
          projectId: project.id,
          projectName: project.name,
          ...entry,
          head,
          taskId: task?.id ?? null,
          taskTitle: task?.title ?? null,
          state: missing
            ? "missing"
            : index === 0
              ? "main"
              : task
                ? "task"
                : owned
                  ? "orphaned"
                  : "external",
          size,
          problem,
          removable: !missing && !problem && index > 0 && owned && !task && entry.branch !== null,
          revision: getProjectRevision(db, project.id),
        });
      }
    }
    return rows;
  }
  return [
    { method: "GET", path: "/api/worktrees", handler: async () => json(await inventory()) },
    {
      method: "POST",
      path: "/api/worktrees/remove",
      handler: async ({ req }) => {
        const input = await readBody(req, worktreeActionSchema);
        const project = getProject(db, input.projectId);
        if (!project) throw new HttpError(404, "No such project.");
        const row = (await inventory(false)).find(
          (row) => row.projectId === project.id && samePath(row.path, input.path),
        );
        if (!row?.removable)
          throw new HttpError(
            409,
            "Only an orphaned worktree in the app's worktree folder can be removed. Refresh the list.",
          );
        requireRevision(getProjectRevision(db, project.id), input.expectedRevision);
        if (row.head !== input.expectedHead || row.branch !== input.expectedBranch)
          throw new HttpError(409, "This worktree changed. Refresh the list before removing it.");
        // Ignored files can be valuable too. Never force removal or delete the retained branch.
        const dirty = await gitOk(row.path, [
          "status",
          "--porcelain",
          "--untracked-files=all",
          "--ignored",
        ]);
        if (dirty.trim())
          throw new HttpError(
            409,
            "This worktree has uncommitted or ignored files. Save them before removing it.",
          );
        if (
          listTasks(db, { includeArchived: true }).some(
            (task) => task.worktreePath && samePath(task.worktreePath, row.path),
          )
        )
          throw new HttpError(409, "A task now owns this worktree. Refresh the list.");
        requireRevision(getProjectRevision(db, project.id), input.expectedRevision);
        if (
          (await headOf(row.path)) !== input.expectedHead ||
          (await gitOk(row.path, ["symbolic-ref", "--quiet", "--short", "HEAD"])).trim() !==
            input.expectedBranch
        )
          throw new HttpError(409, "This worktree changed. Refresh the list.");
        await gitOk(project.path, ["worktree", "remove", "--", row.path]);
        return new Response(null, { status: 204 });
      },
    },
    {
      method: "POST",
      path: "/api/worktrees/reveal",
      handler: async ({ req }) => {
        const input = await readBody(req, worktreeActionSchema);
        const row = (await inventory(false)).find(
          (row) => row.projectId === input.projectId && samePath(row.path, input.path),
        );
        if (!row || !existsSync(row.path))
          throw new HttpError(404, "This worktree folder is gone. Refresh the list.");
        requireRevision(row.revision, input.expectedRevision);
        const command =
          process.platform === "darwin"
            ? "open"
            : process.platform === "win32"
              ? "explorer"
              : "xdg-open";
        const executable = resolveExecutable(command);
        if (!executable)
          throw new HttpError(503, "No file manager is available. Copy the worktree path instead.");
        const child = Bun.spawn([executable, row.path], { stdout: "ignore", stderr: "ignore" });
        if ((await child.exited) !== 0)
          throw new HttpError(
            502,
            "The file manager could not open this folder. Copy the path instead.",
          );
        return new Response(null, { status: 204 });
      },
    },
  ];
}
