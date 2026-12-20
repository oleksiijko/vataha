// /api/tasks/** (docs/ARCHITECTURE.md, section 12).

import {
  referenceCheckSchema,
  savedMessageActionSchema,
  taskMessageSchema,
} from "@shared/composer";
import { continueTaskSchema } from "@shared/config";
import {
  deleteTaskQuerySchema,
  type ItemsPage,
  itemsQuerySchema,
  newTaskSchema,
  refreshTaskLaunchSchema,
  type Task,
  taskPatchSchema,
  taskSearchQuerySchema,
  taskSeenSchema,
} from "@shared/contracts";
import { revisionHeaderSchema, revisionInputSchema } from "@shared/revision";
import type { Bus } from "../bus";
import type { Db } from "../db/db";
import { requireRevision } from "../db/revision";
import { getTask, listTaskSessionIds, listTasks } from "../db/rows";
import { HttpError, json, type RouteModule, readBody, readQuery } from "../http/server";
import type { ItemPager } from "../sessions/types";
import { listReferenceFiles, referenceScope, resolveReference } from "../workspaces/references";
import { searchTaskHistory, taskItemContext } from "./history";
import { createSavedMessages } from "./saved-messages";
import type { TaskRuntime } from "./types";

export function taskRoutes(deps: {
  db: Db;
  bus: Bus;
  tasks: TaskRuntime;
  pageItems: ItemPager;
}): RouteModule {
  const { db, tasks } = deps;
  const saved = createSavedMessages(db, deps.bus, tasks.send);
  const current = (id: string | undefined, req?: Request): Task => {
    const task = id ? getTask(db, id) : null;
    if (!task) throw new HttpError(404, "No such task.");
    const expected = req?.headers.get("If-Match");
    if (expected !== null && expected !== undefined) {
      const parsed = revisionHeaderSchema.safeParse(expected);
      if (!parsed.success) throw new HttpError(400, "If-Match must be a revision number.");
      requireRevision(task.revision, parsed.data);
    }
    return task;
  };
  // Failures of the start steps are recorded on the task, which is what the UI shows.
  const inBackground = (done: Promise<void>) => done.catch(() => {});

  return [
    {
      method: "POST",
      path: "/api/tasks/:id/auto-resume/cancel",
      handler: async ({ req, params }) => {
        const { expectedRevision } = await readBody(req, revisionInputSchema);
        return json(tasks.cancelAutoResume(current(params.id).id, expectedRevision));
      },
    },
    {
      method: "GET",
      path: "/api/tasks/:id/saved-messages",
      handler: ({ params }) => json(saved.read(current(params.id).id)),
    },
    {
      method: "POST",
      path: "/api/tasks/:id/saved-messages",
      waits: true,
      handler: async ({ req, params }) =>
        json(
          await saved.write(current(params.id).id, await readBody(req, savedMessageActionSchema)),
        ),
    },
    {
      method: "GET",
      path: "/api/tasks/:id/reference-files",
      handler: async ({ params }) =>
        json(await listReferenceFiles(await referenceScope(db, current(params.id)))),
    },
    {
      method: "POST",
      path: "/api/tasks/:id/reference-check",
      handler: async ({ req, params }) => {
        const task = current(params.id);
        const { paths } = await readBody(req, referenceCheckSchema);
        const scope = await referenceScope(db, task);
        const listed = scope.ref ? await listReferenceFiles(scope) : null;
        const valid = paths.filter((path) =>
          listed
            ? listed.paths.includes(path) || listed.paths.includes(`${path}/`)
            : resolveReference(scope.dir, path) !== null,
        );
        return json({
          valid,
          unresolved: paths.filter((path) => !valid.includes(path) && !listed?.truncated),
        });
      },
    },
    {
      method: "GET",
      path: "/api/tasks/:id/search",
      handler: async ({ req, params, url }) =>
        json(
          await searchTaskHistory(
            db,
            current(params.id).id,
            readQuery(url, taskSearchQuerySchema),
            deps.pageItems,
            req.signal,
          ),
        ),
    },
    {
      method: "GET",
      path: "/api/tasks/:id/items/:itemId/context",
      handler: ({ params }) =>
        json(taskItemContext(db, current(params.id).id, params.itemId ?? "", deps.pageItems)),
    },
    {
      method: "POST",
      path: "/api/tasks/:id/restore",
      waits: true,
      handler: async ({ req, params }) => {
        const id = current(params.id).id;
        const { expectedRevision } = await readBody(req, revisionInputSchema);
        return json(await tasks.restore(id, expectedRevision));
      },
    },
    {
      method: "POST",
      path: "/api/tasks/:id/seen",
      handler: async ({ req, params }) => {
        const id = current(params.id).id;
        const { throughSeq, expectedRevision } = await readBody(req, taskSeenSchema);
        return json(tasks.markSeen(id, throughSeq, expectedRevision));
      },
    },
    {
      method: "POST",
      path: "/api/tasks/:id/unread",
      handler: async ({ req, params }) => {
        const id = current(params.id).id;
        const { expectedRevision } = await readBody(req, revisionInputSchema);
        return json(tasks.markUnread(id, expectedRevision));
      },
    },
    { method: "GET", path: "/api/tasks", handler: () => json(listTasks(db)) },
    {
      method: "POST",
      path: "/api/tasks",
      handler: async ({ req }) => json(await tasks.create(await readBody(req, newTaskSchema)), 201),
    },
    {
      method: "PATCH",
      path: "/api/tasks/:id",
      handler: async ({ req, params }) => {
        const id = current(params.id).id;
        return json(tasks.update(id, await readBody(req, taskPatchSchema)));
      },
    },
    {
      method: "DELETE",
      path: "/api/tasks/:id",
      // Stopping the agent and removing the worktree can take a while.
      waits: true,
      handler: async ({ req, params, url }) => {
        const { force } = readQuery(url, deleteTaskQuerySchema);
        await tasks.remove(current(params.id, req).id, { force });
        return new Response(null, { status: 204 });
      },
    },
    {
      method: "POST",
      path: "/api/tasks/:id/launch",
      handler: async ({ req, params }) => {
        const id = current(params.id).id;
        return json(tasks.refreshLaunch(id, await readBody(req, refreshTaskLaunchSchema)));
      },
    },
    {
      method: "POST",
      path: "/api/tasks/:id/start",
      handler: ({ req, params }) => {
        const { task, done } = tasks.begin(current(params.id, req).id);
        inBackground(done);
        return json(task, 202);
      },
    },
    {
      method: "POST",
      path: "/api/tasks/:id/continue",
      handler: async ({ req, params }) => {
        const id = current(params.id).id;
        // The body is optional: `{ "overrideBudget": true }` continues past the budget.
        const { overrideBudget } =
          (await req.clone().text()).trim() === ""
            ? { overrideBudget: false }
            : await readBody(req, continueTaskSchema);
        // Check after reading the body, immediately before the synchronous claim.
        current(id, req);
        const { task, done } = tasks.beginResume(id, { overrideBudget });
        inBackground(done);
        return json(task, 202);
      },
    },
    {
      method: "POST",
      path: "/api/tasks/:id/send",
      handler: async ({ req, params }) => {
        const id = current(params.id).id;
        const { text, expectedRevision } = await readBody(req, taskMessageSchema);
        await tasks.send(id, text, expectedRevision);
        return json(current(id));
      },
    },
    {
      method: "POST",
      path: "/api/tasks/:id/stop",
      waits: true,
      handler: async ({ req, params }) => {
        const id = current(params.id, req).id;
        await tasks.stop(id);
        return json(current(id));
      },
    },
    {
      method: "POST",
      path: "/api/tasks/:id/done",
      waits: true,
      handler: async ({ req, params }) => {
        const id = current(params.id, req).id;
        const { expectedRevision } = await readBody(req, revisionInputSchema);
        await tasks.markDone(id, expectedRevision);
        return json(current(id));
      },
    },
    {
      method: "POST",
      path: "/api/tasks/:id/archive",
      waits: true,
      handler: async ({ req, params }) => {
        const id = current(params.id, req).id;
        await tasks.archive(id);
        return json(current(id));
      },
    },
    {
      method: "GET",
      path: "/api/tasks/:id/items",
      handler: ({ params, url }) => {
        const task = current(params.id);
        const query = readQuery(url, itemsQuerySchema);
        // Every session the task had: a new agent takes over in a session of its own.
        const pages = listTaskSessionIds(db, task.id).map((sessionId) =>
          deps.pageItems(sessionId, { before: query.before, limit: query.limit }),
        );
        const items = pages.flatMap((p) => p.items).sort((a, b) => a.seq - b.seq);
        const kept = items.slice(-query.limit);
        const page: ItemsPage = {
          items: kept,
          hasMore: items.length > kept.length || pages.some((p) => p.hasMore),
        };
        return json(page);
      },
    },
    {
      method: "GET",
      path: "/api/tasks/:id/changes",
      handler: async ({ params }) => json(await tasks.changes(current(params.id).id)),
    },
  ];
}
