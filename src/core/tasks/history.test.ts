import { afterEach, expect, test } from "bun:test";
import { rmSync } from "node:fs";
import type { Item, Session } from "@shared/contracts";
import { newId } from "@shared/ids";
import { seeder } from "../advisor/test-kit";
import { openDatabase } from "../db/db";
import { insertRow, itemToRow, listItems, sessionToRow } from "../db/rows";
import { makeTempDir } from "../testing";
import { searchTaskHistory, taskItemContext } from "./history";

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const close of cleanups.splice(0)) close();
});

function history() {
  const dir = makeTempDir();
  const db = openDatabase(dir);
  cleanups.push(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const seed = seeder(db);
  const project = seed.project();
  const task = seed.task(project, seed.agent());
  const session = (taskId: string): Session => {
    const value: Session = {
      id: newId(),
      kind: "task",
      taskId,
      engineId: "fake",
      engineSessionId: null,
      cwd: dir,
      createdAt: Date.now(),
    };
    insertRow(db, "sessions", sessionToRow(value, newId()));
    return value;
  };
  const first = session(task.id);
  const second = session(task.id);
  const items: Item[] = [];
  for (let seq = 1; seq <= 1600; seq++) {
    const item: Item = {
      id: newId(),
      sessionId: seq < 800 ? first.id : second.id,
      turnId: null,
      seq,
      createdAt: seq,
      updatedAt: seq,
      kind: "agent_message",
      text: seq % 50 === 0 ? `Needle [.*] café at ${seq}` : `ordinary message ${seq}`,
    };
    insertRow(db, "items", itemToRow(item));
    items.push(item);
  }
  const pageItems = (sessionId: string, page: { before?: number; limit: number }) =>
    listItems(db, sessionId, page);
  return { db, task, session, seed, project, items, pageItems };
}

test("search visits every session in bounded pages, treats metacharacters literally, and finds old context", async () => {
  const h = history();
  const signal = new AbortController().signal;
  const seqs: number[] = [];
  let before: number | undefined;
  do {
    const page = await searchTaskHistory(
      h.db,
      h.task.id,
      { query: "NEEDLE [.*] CAFÉ", limit: 7, before },
      h.pageItems,
      signal,
    );
    expect(page.matches.length).toBeLessThanOrEqual(7);
    expect(page.matches.every((match) => match.snippet.includes("Needle"))).toBe(true);
    seqs.push(...page.matches.map((match) => match.seq));
    before = page.nextBefore ?? undefined;
  } while (before !== undefined);
  expect(seqs).toEqual(Array.from({ length: 32 }, (_, index) => 1600 - 50 * index));
  const old = h.items[49];
  if (!old) throw new Error("Missing old item");
  const context = taskItemContext(h.db, h.task.id, old.id, h.pageItems);
  expect(context.items).toHaveLength(51);
  expect(context.items.map((item) => item.id)).toContain(old.id);
  expect(context).toMatchObject({ hasMore: true, hasLater: true });
  const empty = await searchTaskHistory(
    h.db,
    h.task.id,
    { query: "not present", limit: 7 },
    h.pageItems,
    signal,
  );
  expect(empty).toEqual({ matches: [], nextBefore: null });
});

test("search includes live text and tool content without searching binary data or another task", async () => {
  const h = history();
  const last = h.items.at(-1);
  if (!last) throw new Error("Missing item");
  const tool: Item = {
    ...last,
    id: newId(),
    seq: 1601,
    kind: "tool_call",
    toolCallId: "opaque-hidden-id",
    title: "Read a file",
    toolKind: "read",
    status: "completed",
    locations: [],
    content: [
      {
        type: "content",
        content: {
          type: "resource",
          resource: { uri: "file:///work/readme", text: "buried result" },
        },
      },
      {
        type: "content",
        content: { type: "image", data: "not-searchable-image", mimeType: "image/png" },
      },
    ],
  };
  insertRow(h.db, "items", itemToRow(tool));
  const tail = (id: string, page: { before?: number; limit: number }) => {
    const result = h.pageItems(id, page);
    return {
      ...result,
      items: result.items.map((item) =>
        item.id === tool.id ? { ...tool, title: "live title" } : item,
      ),
    };
  };
  const search = (query: string) =>
    searchTaskHistory(h.db, h.task.id, { query, limit: 20 }, tail, new AbortController().signal);
  expect((await search("live title")).matches.map((match) => match.itemId)).toEqual([tool.id]);
  expect((await search("buried result")).matches.map((match) => match.itemId)).toEqual([tool.id]);
  expect((await search("not-searchable-image")).matches).toEqual([]);
  const other = h.seed.task(h.project, null);
  expect(() => taskItemContext(h.db, other.id, tool.id, tail)).toThrow("no longer available");
  expect(
    (
      await searchTaskHistory(
        h.db,
        other.id,
        { query: "Needle", limit: 20 },
        tail,
        new AbortController().signal,
      )
    ).matches,
  ).toEqual([]);
  const controller = new AbortController();
  controller.abort();
  await expect(
    searchTaskHistory(h.db, h.task.id, { query: "Needle", limit: 20 }, tail, controller.signal),
  ).rejects.toThrow();
});
