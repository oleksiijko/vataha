import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import {
  ATTACHMENT_FOLDER,
  fileInputSchema,
  MAX_ATTACHMENT_BYTES,
  uploadInputSchema,
} from "@shared/composer-tools";
import { newId } from "@shared/ids";
import { type Db, transaction } from "../db/db";
import { requireRevision } from "../db/revision";
import { getProject, getTask } from "../db/rows";
import { HttpError, json, type RouteModule, readBody, readQuery } from "../http/server";
import { isInside } from "../platform/paths";
import { resolveExecutable } from "../platform/process";
import { imageMime, taskFile, taskFileBytes } from "../workspaces/task-files";

export function fileRoutes(db: Db): RouteModule {
  function scope(id: string | undefined) {
    const task = getTask(db, id ?? "");
    const project = task ? getProject(db, task.projectId) : null;
    if (!task || !project) throw new HttpError(404, "No such task.");
    return {
      task,
      roots: [task.worktreePath, project.path].filter((path): path is string => path !== null),
    };
  }
  return [
    {
      method: "POST",
      path: "/api/tasks/:id/attachments",
      handler: async ({ req, params }) => {
        const input = await readBody(req, uploadInputSchema);
        const bytes = Buffer.from(input.data, "base64");
        if (bytes.length === 0 || bytes.length > MAX_ATTACHMENT_BYTES)
          throw new HttpError(400, "Choose a nonempty file smaller than 5 MB.");
        const { task, roots } = scope(params.id);
        if (task.archivedAt !== null) throw new HttpError(409, "This task is archived.");
        if (!task.worktreePath && task.isolation !== "none")
          throw new HttpError(409, "Start this task before attaching files.");
        const root = roots[0];
        if (!root) throw new HttpError(404, "No task folder.");
        const path = `${ATTACHMENT_FOLDER}/${newId()}/${input.name}`;
        transaction(db, () => {
          requireRevision(getTask(db, task.id)?.revision ?? -1, input.expectedRevision);
          const folder = join(root, ATTACHMENT_FOLDER);
          mkdirSync(folder, { recursive: true, mode: 0o700 });
          if (!isInside(realpathSync.native(folder), realpathSync.native(root)))
            throw new HttpError(400, "The attachment folder points outside this task.");
          mkdirSync(dirname(join(root, path)), { recursive: false, mode: 0o700 });
          writeFileSync(join(root, path), bytes, { flag: "wx", mode: 0o600 });
        });
        return json({ path, name: input.name }, 201);
      },
    },
    {
      method: "GET",
      path: "/api/tasks/:id/file",
      handler: ({ params, url }) => {
        const { path } = readQuery(url, fileInputSchema);
        const { path: file, bytes } = taskFileBytes(scope(params.id).roots, path);
        const mime = imageMime(bytes);
        return new Response(bytes, {
          headers: {
            "Content-Type": mime ?? "application/octet-stream",
            "Content-Security-Policy":
              "sandbox; default-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
            "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(basename(file))}`,
            "X-Content-Type-Options": "nosniff",
            "Cache-Control": "no-store",
          },
        });
      },
    },
    {
      method: "POST",
      path: "/api/tasks/:id/reveal-file",
      handler: async ({ req, params }) => {
        const { path } = await readBody(req, fileInputSchema);
        const file = taskFile(scope(params.id).roots, path);
        const argv =
          process.platform === "darwin"
            ? ["open", "-R", file]
            : process.platform === "win32"
              ? ["explorer.exe", dirname(file)]
              : ["xdg-open", dirname(file)];
        const executable = resolveExecutable(argv[0] ?? "");
        if (!executable)
          throw new HttpError(
            503,
            "The desktop file browser is unavailable. Open the task folder manually.",
          );
        const child = Bun.spawn([executable, ...argv.slice(1)], {
          stdin: "ignore",
          stdout: "ignore",
          stderr: "ignore",
        });
        if ((await child.exited) !== 0)
          throw new HttpError(503, "Could not reveal this file. Open the task folder manually.");
        return json({ ok: true });
      },
    },
  ];
}
