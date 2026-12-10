// Project notes over HTTP (/api/projects/:id/notes, /api/notes/:id) and as the crew tools
// note_add and note_list (docs/ARCHITECTURE.md, section 20).

import {
  idSchema,
  noteInputSchema,
  noteListInputSchema,
  notePatchSchema,
  notesQuerySchema,
  type Task,
} from "@shared/contracts";
import { randomHex } from "@shared/ids";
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
        const { note, replaced } = await notes.add(project.id, input, {
          author: "user",
          sourceTaskId: null,
          folder: project.path,
        });
        return json(note, replaced ? 200 : 201);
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
      handler: ({ params }) => {
        notes.remove(params.id ?? "");
        return new Response(null, { status: 204 });
      },
    },
  ];
}

function requireTask(task: Task | null): Task {
  if (!task) throw new ToolError("This tool works only in a task's session.");
  return task;
}

/** Adds note_add and note_list to every task session. */
export function registerNoteTools(registry: McpToolRegistry, deps: { notes: NoteService }): void {
  const { notes } = deps;
  registry.add(
    "crew",
    defineTool({
      name: "note_add",
      description:
        "Record one thing the next agent working on this project would need to know: one fact per note, with the files it is about in refs. A note with the same title as an existing one replaces it. Files are checked in your workspace; a note with a missing file is refused.",
      input: noteInputSchema,
      async run(input, ctx) {
        const task = requireTask(ctx.task);
        const { note, replaced } = await notes.add(task.projectId, input, {
          author: "agent",
          sourceTaskId: task.id,
          folder: ctx.session.cwd,
        });
        return `${replaced ? "Replaced the note" : "Saved the note"} "${note.title}".`;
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
