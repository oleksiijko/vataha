import type {
  ContentBlock,
  Item,
  ItemContext,
  TaskSearchPage,
  TaskSearchQuery,
} from "@shared/contracts";
import type { Db } from "../db/db";
import { getItem, getRoomMessage, type ItemRow, itemFromRow, listTaskSessionIds } from "../db/rows";
import { HttpError } from "../http/server";
import type { ItemPager } from "../sessions/types";

function contentText(content: ContentBlock): string {
  switch (content.type) {
    case "text":
      return content.text;
    case "resource":
      return "text" in content.resource ? content.resource.text : "";
    case "resource_link":
      return [content.name, content.title, content.description].filter(Boolean).join("\n");
    case "image":
    case "audio":
      return "";
  }
}

/** Only conversation content: never ids, engine metadata or binary attachments. */
function searchableText(db: Db, item: Item): string {
  switch (item.kind) {
    case "user_message":
    case "agent_message":
    case "agent_thought":
      return item.text;
    case "notice":
      return [item.text, item.compaction?.summary ?? ""].filter(Boolean).join("\n");
    case "question":
      return [item.text, ...item.options, item.answer ?? ""].join("\n");
    case "plan":
      return item.entries.map((entry) => entry.content).join("\n");
    case "permission":
      return item.options.map((option) => option.name).join("\n");
    case "proposal":
      return [item.summary, JSON.stringify(item.items)].join("\n");
    case "tool_call":
      return [
        item.title,
        JSON.stringify(item.input) ?? "",
        ...item.locations.map((location) => location.path),
        ...item.content.map((content) =>
          content.type === "content"
            ? contentText(content.content)
            : content.type === "diff"
              ? [content.path, content.oldText, content.newText].join("\n")
              : "",
        ),
      ].join("\n");
    case "room_digest":
      return item.messageIds
        .map((id) => getRoomMessage(db, id))
        .filter((message) => message?.roomId === item.roomId)
        .map((message) => message?.text ?? "")
        .join("\n");
  }
}

function liveTail(db: Db, taskId: string, pageItems: ItemPager): Map<string, Item> {
  return new Map(
    listTaskSessionIds(db, taskId).flatMap((id) =>
      pageItems(id, { limit: 1 }).items.map((item) => [item.id, item] as const),
    ),
  );
}

/** Scan bounded batches; yield between them so a long history cannot starve live frames. */
export async function searchTaskHistory(
  db: Db,
  taskId: string,
  query: TaskSearchQuery,
  pageItems: ItemPager,
  signal: AbortSignal,
): Promise<TaskSearchPage> {
  const tail = liveTail(db, taskId, pageItems);
  const needle = query.query.toLowerCase();
  const matches: TaskSearchPage["matches"] = [];
  const batch = db.query<ItemRow, [string, number]>(`SELECT i.* FROM items i
    JOIN sessions s ON s.id = i.session_id
    WHERE s.task_id = ?1 AND i.seq < ?2 ORDER BY i.seq DESC LIMIT 200`);
  let before = query.before ?? Number.MAX_SAFE_INTEGER;
  for (;;) {
    signal.throwIfAborted();
    const rows = batch.all(taskId, before);
    for (const row of rows) {
      const item = tail.get(row.id) ?? itemFromRow(row);
      const text = searchableText(db, item).replace(/\p{C}/gu, " ").replace(/\s+/gu, " ");
      const offset = text.toLowerCase().indexOf(needle);
      if (offset < 0) continue;
      if (matches.length === query.limit) {
        return { matches, nextBefore: matches.at(-1)?.seq ?? null };
      }
      const start = Math.max(0, offset - 60);
      const end = Math.min(text.length, offset + needle.length + 120);
      matches.push({
        itemId: item.id,
        seq: item.seq,
        snippet: `${start > 0 ? "…" : ""}${text.slice(start, end)}${end < text.length ? "…" : ""}`,
      });
    }
    if (rows.length < 200) return { matches, nextBefore: null };
    before = rows.at(-1)?.seq ?? before;
    await Bun.sleep(0);
  }
}

/** A separate window, never merged into the tail cache: that would leave invisible gaps. */
export function taskItemContext(
  db: Db,
  taskId: string,
  itemId: string,
  pageItems: ItemPager,
): ItemContext {
  const item = getItem(db, itemId);
  if (!item || !listTaskSessionIds(db, taskId).includes(item.sessionId)) {
    throw new HttpError(404, "This message is no longer available. Search again.");
  }
  const before = db
    .query<ItemRow, [string, number]>(`SELECT i.* FROM items i
    JOIN sessions s ON s.id = i.session_id WHERE s.task_id = ?1 AND i.seq <= ?2
    ORDER BY i.seq DESC LIMIT 27`)
    .all(taskId, item.seq);
  const after = db
    .query<ItemRow, [string, number]>(`SELECT i.* FROM items i
    JOIN sessions s ON s.id = i.session_id WHERE s.task_id = ?1 AND i.seq > ?2
    ORDER BY i.seq ASC LIMIT 26`)
    .all(taskId, item.seq);
  const tail = liveTail(db, taskId, pageItems);
  return {
    items: [...before.slice(0, 26).reverse(), ...after.slice(0, 25)].map(
      (row) => tail.get(row.id) ?? itemFromRow(row),
    ),
    hasMore: before.length > 26,
    hasLater: after.length > 25,
  };
}
