import {
  commandsSchema,
  promptInputSchema,
  promptPatchSchema,
  savedPromptSchema,
} from "@shared/composer-tools";
import { itemsQuerySchema } from "@shared/contracts";
import { newId } from "@shared/ids";
import { splitLaunchPrompt } from "@shared/launch-prompt";
import { revisionInputSchema } from "@shared/revision";
import { z } from "zod";
import { type Db, transaction } from "../db/db";
import { requireRevision } from "../db/revision";
import { getTask, type ItemRow, itemFromRow, listTaskSessionIds } from "../db/rows";
import { HttpError, json, type RouteModule, readBody, readQuery } from "../http/server";

export function composerRoutes(db: Db): RouteModule {
  const prompts = () =>
    z
      .array(savedPromptSchema)
      .parse(db.query("SELECT * FROM saved_prompts ORDER BY title, id").all());
  return [
    { method: "GET", path: "/api/prompts", handler: () => json(prompts()) },
    {
      method: "POST",
      path: "/api/prompts",
      handler: async ({ req }) => {
        const input = await readBody(req, promptInputSchema);
        const id = newId();
        db.query("INSERT INTO saved_prompts(id,title,text) VALUES (?1,?2,?3)").run(
          id,
          input.title,
          input.text,
        );
        return json(savedPromptSchema.parse({ id, ...input, revision: 0 }), 201);
      },
    },
    ...(["PATCH", "DELETE"] as const).map((method) => ({
      method,
      path: "/api/prompts/:id",
      handler: async ({ req, params }: Parameters<RouteModule[number]["handler"]>[0]) => {
        const patch = method === "PATCH" ? await readBody(req, promptPatchSchema) : null;
        const input = patch ?? (await readBody(req, revisionInputSchema));
        transaction(db, () => {
          const current = prompts().find((prompt) => prompt.id === params.id);
          if (!current) throw new HttpError(409, "This saved prompt was deleted. Reload the list.");
          const revision = requireRevision(current.revision, input.expectedRevision);
          if (patch)
            db.query("UPDATE saved_prompts SET title=?2,text=?3,revision=?4 WHERE id=?1").run(
              current.id,
              patch.title,
              patch.text,
              revision,
            );
          else db.query("DELETE FROM saved_prompts WHERE id=?1").run(current.id);
        });
        return method === "DELETE" ? new Response(null, { status: 204 }) : json(prompts());
      },
    })),
    {
      method: "GET",
      path: "/api/tasks/:id/commands",
      handler: ({ params }) => {
        const task = getTask(db, params.id ?? "");
        if (!task) throw new HttpError(404, "No such task.");
        const row = db
          .query<{ commands: string }, [string]>(
            "SELECT commands FROM session_commands WHERE session_id=?1",
          )
          .get(listTaskSessionIds(db, task.id).at(-1) ?? "");
        return json(row ? commandsSchema.parse(JSON.parse(row.commands)) : []);
      },
    },
    {
      method: "GET",
      path: "/api/tasks/:id/sent-history",
      handler: ({ params, url }) => {
        if (!getTask(db, params.id ?? "")) throw new HttpError(404, "No such task.");
        const { before, limit } = readQuery(url, itemsQuerySchema);
        const rows = db
          .query<
            ItemRow,
            [string, number, number]
          >(`SELECT i.* FROM items i JOIN sessions s ON s.id=i.session_id
        WHERE s.task_id=?1 AND i.kind='user_message' AND i.seq<?2
        AND json_extract(i.data,'$.queued')=0 AND json_extract(i.data,'$.origin') IS NULL
        AND json_extract(i.data,'$.nativeSessionId') IS NULL
        ORDER BY i.seq DESC LIMIT ?3`)
          .all(params.id ?? "", before ?? Number.MAX_SAFE_INTEGER, limit + 1);
        return json({
          messages: rows.slice(0, limit).map((row) => {
            const item = itemFromRow(row);
            if (item.kind !== "user_message") throw new Error("Expected a user message");
            return {
              id: item.id,
              seq: item.seq,
              createdAt: item.createdAt,
              text: splitLaunchPrompt(item.text).prompt,
            };
          }),
          before: rows.length > limit ? (rows[limit - 1]?.seq ?? null) : null,
        });
      },
    },
  ];
}
