import { describe, expect, test } from "bun:test";
import type { Item } from "@shared/contracts";
import { itemFactory } from "../app/preview/sample-transcript";
import { foldItemFrame, mergeNewestPage } from "./items";

describe("mergeNewestPage", () => {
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
