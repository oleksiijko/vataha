// Project notes over HTTP (/api/projects/:id/notes, /api/notes/:id) and as the crew tools
// note_add, note_update and note_list (docs/ARCHITECTURE.md, section 20).

import {
  idSchema,
  noteInputSchema,
  noteListInputSchema,
  notePatchSchema,
  notesQuerySchema,
  noteUpdateInputSchema,
  type Task,
} from "@shared/contracts";
import { randomHex } from "@shared/ids";
import { REVISION_CONFLICT, revisionInputSchema } from "@shared/revision";
import type { Db } from "../db/db";
import { getProject } from "../db/rows";
import { HttpError, json, type RouteModule, readBody, readQuery } from "../http/server";
import { defineTool, type McpToolRegistry, ToolError } from "../mcp/server";
import type { NoteService } from "./notes";
import { composeNoteList } from "./prompt";

export function noteRoutes(deps: { db: Db; notes: NoteService }): RouteModule {
  const { db, notes } = deps;
  const mustProject = (id: string | undefined) => {
    const project = id ? getProject(db, id) : null;
    if (!project) throw new HttpError(404, "No such project.");
    return project;
  };
  return [
    {
      method: "GET",
      path: "/api/projects/:id/notes",
      handler: async ({ params, url }) => {
        const project = mustProject(params.id);
        const { query } = readQuery(url, notesQuerySchema);
        return json(await notes.list(project.id, query ? { query } : {}));
      },
    },
    {
      method: "POST",
      path: "/api/projects/:id/notes",
      handler: async ({ req, params }) => {
        const project = mustProject(params.id);
        const input = await readBody(req, noteInputSchema);
        const { note } = await notes.add(project.id, input, {
          author: "user",
          sourceTaskId: null,
          folder: project.path,
        });
        return json(note, 201);
      },
    },
    {
      method: "PATCH",
      path: "/api/notes/:id",
      handler: async ({ req, params }) => {
        // An unknown note is a 404 whatever the body says.
        const id = idSchema.safeParse(params.id);
        if (!id.success || !db.query("SELECT 1 FROM notes WHERE id = ?1").get(id.data)) {
          throw new HttpError(404, "No such note.");
        }
        return json(await notes.update(id.data, await readBody(req, notePatchSchema)));
      },
    },
    {
      method: "DELETE",
      path: "/api/notes/:id",
      handler: async ({ req, params }) => {
        const id = params.id ?? "";
        if (!db.query("SELECT 1 FROM notes WHERE id = ?1").get(id))
          throw new HttpError(404, "No such note.");
        notes.remove(id, (await readBody(req, revisionInputSchema)).expectedRevision);
        return new Response(null, { status: 204 });
      },
    },
  ];
}

function requireTask(task: Task | null): Task {
  if (!task) throw new ToolError("This tool works only in a task's session.");
  return task;
}

/** Adds the project-scoped note tools to every task session. */
export function registerNoteTools(registry: McpToolRegistry, deps: { notes: NoteService }): void {
  const { notes } = deps;
  registry.add(
    "crew",
    defineTool({
      name: "note_add",
      description:
        "Record one thing the next agent working on this project would need to know: one fact per note, with the files it is about in refs. Adding is create-only; to correct an existing note, read its id and revision with note_list, then use note_update. Files are checked in your workspace; a note with a missing file is refused.",
      input: noteInputSchema,
      async run(input, ctx) {
        const task = requireTask(ctx.task);
        const { note } = await notes.add(task.projectId, input, {
          author: "agent",
          sourceTaskId: task.id,
          folder: ctx.session.cwd,
        });
        return `Saved the note "${note.title}".`;
      },
    }),
  );
  registry.add(
    "crew",
    defineTool({
      name: "note_update",
      description:
        "Update a note using its id and expectedRevision from note_list. If it changed, read it again and retry. Files are checked in your workspace.",
      input: noteUpdateInputSchema,
      async run({ id, ...patch }, ctx) {
        const task = requireTask(ctx.task);
        try {
          const note = await notes.update(id, patch, {
            author: "agent",
            sourceTaskId: task.id,
            folder: ctx.session.cwd,
          });
          return `Updated the note "${note.title}" (id=${note.id} revision=${note.revision}).`;
        } catch (error) {
          if (
            error instanceof HttpError &&
            error.status === 409 &&
            error.message === REVISION_CONFLICT
          ) {
            throw new ToolError(
              `${REVISION_CONFLICT} Read the note again with note_list, then retry.`,
            );
          }
          throw error;
        }
      },
    }),
  );
  registry.add(
    "crew",
    defineTool({
      name: "note_list",
      description:
        "Read the notes that earlier agents and the user recorded about this project, most recent first. Filter by the files they are about (paths) or by words (query).",
      input: noteListInputSchema,
      async run(input, ctx) {
        const task = requireTask(ctx.task);
        const found = await notes.list(task.projectId, {
          ...(input.query ? { query: input.query } : {}),
          ...(input.paths ? { paths: input.paths } : {}),
        });
        return composeNoteList(found, randomHex(4));
      },
    }),
  );
}
