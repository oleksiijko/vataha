import { databaseStatsSchema, retentionDaysSchema } from "@shared/maintenance";
import { revisionInputSchema } from "@shared/revision";
import { HttpError, json, type RouteModule, readBody } from "../http/server";
import { advanceSettingsRevision, settingsRevision } from "../tasks/settings";
import { type Db, transaction } from "./db";
import { getItem, getSetting, itemToRow } from "./rows";

const DAY_MS = 86_400_000;
const TRIM_BYTES = 4096;
const PAGE_SIZE = 16;

export function databaseStats(db: Db) {
  const pages = db.query<{ page_count: number }, []>("PRAGMA page_count").get()?.page_count ?? 0;
  const free =
    db.query<{ freelist_count: number }, []>("PRAGMA freelist_count").get()?.freelist_count ?? 0;
  const size = db.query<{ page_size: number }, []>("PRAGMA page_size").get()?.page_size ?? 0;
  const active =
    db.query<{ n: number }, []>("SELECT count(*) AS n FROM tasks WHERE status = 'working'").get()
      ?.n ?? 0;
  const turns =
    db.query<{ n: number }, []>("SELECT count(*) AS n FROM turns WHERE status = 'running'").get()
      ?.n ?? 0;
  return databaseStatsSchema.parse({
    revision: settingsRevision(db),
    sizeBytes: pages * size,
    reclaimableBytes: free * size,
    estimatedBytes: (pages - free) * size,
    busy: active + turns > 0,
  });
}

/** Page by id and yield between transactions; an unarchive or setting change wins before the next page. */
export async function trimArchivedHistory(
  db: Db,
  stopped: () => boolean = () => false,
): Promise<number> {
  let afterSession = "";
  let trimmed = 0;
  while (!stopped()) {
    const days = retentionDaysSchema.safeParse(
      getSetting(db, "archivedHistoryRetentionDays") ?? "off",
    );
    if (!days.success || days.data === "off") return trimmed;
    const session = db
      .query<{ id: string }, [string, number]>(`
      SELECT sessions.id FROM tasks JOIN sessions ON sessions.task_id = tasks.id
      WHERE tasks.archived_at IS NOT NULL AND tasks.archived_at <= ?2 AND sessions.id > ?1
      ORDER BY sessions.id LIMIT 1`)
      .get(afterSession, Date.now() - days.data * DAY_MS);
    if (!session) return trimmed;
    afterSession = session.id;
    let afterSeq = -1;
    while (!stopped()) {
      const current = retentionDaysSchema.safeParse(
        getSetting(db, "archivedHistoryRetentionDays") ?? "off",
      );
      if (!current.success || current.data === "off") return trimmed;
      const cutoff = Date.now() - current.data * DAY_MS;
      const rows = transaction(db, () => {
        // The session index bounds every page. Recheck archive eligibility after each yield.
        const page = db
          .query<{ id: string; seq: number; bytes: number }, [string, number, number]>(`
          SELECT items.id, items.seq, length(CAST(items.data AS BLOB)) AS bytes
          FROM items JOIN sessions ON sessions.id = items.session_id JOIN tasks ON tasks.id = sessions.task_id
          WHERE items.session_id = ?1 AND items.seq > ?2
            AND tasks.archived_at IS NOT NULL AND tasks.archived_at <= ?3
          ORDER BY items.seq LIMIT ${PAGE_SIZE}`)
          .all(session.id, afterSeq, cutoff);
        for (const row of page) {
          afterSeq = row.seq;
          if (row.bytes <= TRIM_BYTES) continue;
          const item = getItem(db, row.id);
          if (item?.kind !== "tool_call" || !["completed", "failed"].includes(item.status))
            continue;
          const bytes = Buffer.byteLength(JSON.stringify(item.content));
          if (bytes <= TRIM_BYTES) continue;
          const data = itemToRow({
            ...item,
            content: [
              {
                type: "content",
                content: {
                  type: "text",
                  text: `[Tool output trimmed by archived-history retention; original ${bytes} bytes.]`,
                },
              },
            ],
          }).data;
          db.query("UPDATE items SET data = ?, updated_at = ? WHERE id = ?").run(
            data,
            Date.now(),
            row.id,
          );
          trimmed++;
        }
        return page;
      });
      await Bun.sleep(0);
      if (rows.length < PAGE_SIZE) break;
    }
    // Even sessions with no eligible output must let other work run.
    await Bun.sleep(0);
  }
  return trimmed;
}

export function createMaintenance(db: Db, active: () => boolean = () => false) {
  let stopped = false;
  let trimming: Promise<void> | null = null;
  let retentionProblem: string | null = null;
  const run = () => {
    if (trimming || stopped) return;
    retentionProblem = null;
    trimming = trimArchivedHistory(db, () => stopped)
      .then(() => undefined)
      .catch((error: unknown) => {
        console.error("[maintenance] Archived history could not be trimmed:", error);
        retentionProblem =
          "Archived history could not be trimmed. Check the core log and restart to retry.";
      })
      .finally(() => {
        trimming = null;
      });
  };
  const boot = setTimeout(run, 90_000);
  const daily = setInterval(run, DAY_MS);
  boot.unref();
  daily.unref();
  const stats = () => {
    const snapshot = databaseStats(db);
    return { ...snapshot, busy: snapshot.busy || trimming !== null || active(), retentionProblem };
  };
  const routes: RouteModule = [
    { method: "GET", path: "/api/db/stats", handler: () => json(stats()) },
    {
      method: "POST",
      path: "/api/db/compact",
      waits: true,
      handler: async ({ req }) => {
        const { expectedRevision } = await readBody(req, revisionInputSchema);
        if (stats().busy)
          throw new HttpError(
            409,
            "Wait for running tasks and history retention to finish, then try compacting again.",
          );
        transaction(db, () => advanceSettingsRevision(db, expectedRevision));
        db.run("VACUUM");
        db.run("PRAGMA wal_checkpoint(TRUNCATE)");
        return json(databaseStats(db));
      },
    },
  ];
  return {
    routes,
    async dispose() {
      stopped = true;
      clearTimeout(boot);
      clearInterval(daily);
      await trimming;
    },
  };
}
