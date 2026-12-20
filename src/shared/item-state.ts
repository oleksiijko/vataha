import { replaceEqualDeep } from "@tanstack/react-query";
import type { BusEventFrame, Item, ItemsPage } from "./contracts";

/** A session's items as loaded so far: ascending by seq; `hasMore` means older pages exist. */
export type ItemsView = { items: Item[]; hasMore: boolean };

const bySeq = (a: Item, b: Item) => a.seq - b.seq || a.createdAt - b.createdAt;

/** Upserts items by id, keeping seq order. */
export function upsertItems(items: Item[], incoming: Item[]): Item[] {
  if (incoming.length === 0) return items;
  const byId = new Map(items.map((item) => [item.id, item]));
  for (const item of incoming) {
    const previous = byId.get(item.id);
    if (
      previous?.kind === "proposal" &&
      item.kind === "proposal" &&
      previous.revision > item.revision
    )
      continue;
    byId.set(item.id, replaceEqualDeep(previous, item));
  }
  return [...byId.values()].sort(bySeq);
}

/**
 * Folds one live frame into the view. `item.delta` appends text to an agent message or
 * thought and stamps it as just active; a delta for an item not loaded yet is dropped (its
 * upsert always comes first).
 */
export function foldItemFrame(view: ItemsView, frame: BusEventFrame): ItemsView {
  if (frame.t === "item.upsert") return { ...view, items: upsertItems(view.items, [frame.item]) };
  if (frame.t !== "item.delta") return view;
  const index = view.items.findIndex((item) => item.id === frame.itemId);
  const target = view.items[index];
  if (
    !target ||
    (target.kind !== "agent_message" &&
      target.kind !== "agent_thought" &&
      target.kind !== "user_message")
  )
    return view;
  const items = view.items.slice();
  // The delta carries no time; it arrived now, so the item was active now.
  items[index] = { ...target, text: target.text + frame.delta, updatedAt: Date.now() };
  return { ...view, items };
}

/**
 * Merges a freshly fetched newest page into what is loaded (after a reconnect). When the
 * page does not reach back to what is loaded, there may be a gap, so the page replaces it.
 */
export function mergeNewestPage(current: ItemsView | undefined, page: ItemsPage): ItemsView {
  if (!current || current.items.length === 0) return page;
  const newestLoaded = current.items.at(-1)?.seq ?? -1;
  const oldestFetched = page.items[0]?.seq ?? Number.POSITIVE_INFINITY;
  if (page.hasMore && oldestFetched > newestLoaded + 1) return page;
  return {
    items: upsertItems(current.items, keepStreamedText(current.items, page.items)),
    // A first page may arrive after live items. When it reaches their oldest boundary,
    // its pagination flag is authoritative; otherwise retain the loaded history boundary.
    hasMore: oldestFetched <= (current.items[0]?.seq ?? Infinity) ? page.hasMore : current.hasMore,
  };
}

/** A message still streaming may have had deltas folded in after the page was read. */
function keepStreamedText(current: Item[], incoming: Item[]): Item[] {
  const byId = new Map(current.map((item) => [item.id, item]));
  return incoming.map((item) => {
    const cached = byId.get(item.id);
    if (
      item.kind !== "agent_message" &&
      item.kind !== "agent_thought" &&
      item.kind !== "user_message"
    )
      return item;
    if (cached?.kind !== item.kind) return item;
    const longer = cached.text.length > item.text.length && cached.text.startsWith(item.text);
    return longer ? { ...item, text: cached.text } : item;
  });
}

/** Prepends an older page. */
export function mergeOlderPage(current: ItemsView, page: ItemsPage): ItemsView {
  return { items: upsertItems(current.items, page.items), hasMore: page.hasMore };
}
