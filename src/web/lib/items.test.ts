import { describe, expect, test } from "bun:test";
import type { Item } from "@shared/contracts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { itemFactory } from "../app/preview/sample-transcript";
import {
  foldItemFrame,
  type ItemsView,
  mergeNewestPage,
  mergeOlderPage,
  upsertItems,
  useSessionItems,
} from "./items";

function SessionQuery({ taskId, items }: { taskId: string; items: Item[] }) {
  useSessionItems({
    taskId,
    fetchPage: async () => ({ items, hasMore: true }),
  });
  return null;
}

test("prepending through the session query preserves existing item identities", () => {
  const client = new QueryClient();
  const queryKey = ["items", "task", "identity-test"];
  const item = itemFactory(Date.now());
  const earlier = item("agent_message", { text: "Earlier" });
  const reply = item("agent_message", { text: "Keep this row mounted" });
  const later = item("agent_message", { text: "Later" });
  client.setQueryData<ItemsView>(queryKey, { items: [reply, later], hasMore: true });
  try {
    // Register the real hook's query options without starting effects, HTTP or a socket.
    renderToString(
      createElement(
        QueryClientProvider,
        { client },
        createElement(SessionQuery, { taskId: "identity-test", items: [reply, later] }),
      ),
    );
    const current = client.getQueryData<ItemsView>(queryKey);
    if (!current) throw new Error("Missing session items");
    client.setQueryData(queryKey, mergeOlderPage(current, { items: [earlier], hasMore: false }));
    const after = client.getQueryData<ItemsView>(queryKey);
    expect(after?.items.map((entry) => entry.id)).toEqual([earlier.id, reply.id, later.id]);
    expect(after?.items[1]).toBe(reply);
  } finally {
    client.clear();
  }
});

test("a re-read shares unchanged items by id while an updated row still changes", () => {
  const item = itemFactory(Date.now());
  const earlier = item("agent_message", { text: "Earlier" });
  const reply = item("agent_message", { text: "Still the same" });
  const current = [reply];
  const reread = upsertItems(current, [earlier, structuredClone(reply)]);
  expect(reread[1]).toBe(reply);
  const updated = upsertItems(reread, [{ ...reply, text: "Changed" }]);
  expect(updated[0]).toBe(earlier);
  expect(updated[1]).not.toBe(reply);
  expect(updated[1]).toMatchObject({ text: "Changed" });
});

describe("mergeNewestPage", () => {
  test("keeps items arriving during the first read and adopts the page's history boundary", () => {
    const item = itemFactory(Date.now());
    const older = item("user_message", { text: "before", queued: false });
    const live = item("agent_message", { text: "during HTTP" });
    const streamed = foldItemFrame({ items: [], hasMore: false }, { t: "item.upsert", item: live });
    const merged = mergeNewestPage(streamed, { items: [older], hasMore: true });
    expect(merged.items.map((entry) => entry.id)).toEqual([older.id, live.id]);
    expect(merged.hasMore).toBe(true);
    expect(mergeNewestPage(streamed, { items: [], hasMore: false }).items).toEqual([live]);
  });

  const item = itemFactory(Date.now());
  const user: Item = item("user_message", { text: "Go", queued: false });
  const reply = item("agent_message", { text: "Paging the list" });

  test("a refetch does not cut a message the live deltas already extended", () => {
    const cached = { items: [user, { ...reply, text: "Paging the list now." }], hasMore: false };
    const merged = mergeNewestPage(cached, { items: [user, reply], hasMore: false });
    expect(merged.items.at(-1)).toMatchObject({ text: "Paging the list now." });
  });

  test("a refetch replaces text that is not an extension of the fetched copy", () => {
    const cached = { items: [user, { ...reply, text: "Something else" }], hasMore: false };
    const merged = mergeNewestPage(cached, { items: [user, reply], hasMore: false });
    expect(merged.items.at(-1)).toMatchObject({ text: "Paging the list" });
  });
});

describe("foldItemFrame", () => {
  test("native prompt chunks survive a refetch of their first chunk", () => {
    const item = itemFactory(Date.now());
    const prompt = item("user_message", {
      text: "Inspect",
      queued: false,
      nativeSessionId: "child",
    });
    const streamed = foldItemFrame(
      { items: [prompt], hasMore: false },
      {
        t: "item.delta",
        sessionId: prompt.sessionId,
        itemId: prompt.id,
        delta: " the repository",
      },
    );
    expect(mergeNewestPage(streamed, { items: [prompt], hasMore: false }).items[0]).toMatchObject({
      text: "Inspect the repository",
    });
  });
  test("a delta marks its message as active now", () => {
    const item = itemFactory(Date.now() - 120_000);
    const reply = item("agent_message", { text: "Here is" });
    const before = Date.now();
    const view = foldItemFrame(
      { items: [reply], hasMore: false },
      { t: "item.delta", sessionId: reply.sessionId, itemId: reply.id, delta: " more" },
    );
    expect(view.items[0]).toMatchObject({ text: "Here is more" });
    expect(view.items[0]?.updatedAt).toBeGreaterThanOrEqual(before);
  });
});
