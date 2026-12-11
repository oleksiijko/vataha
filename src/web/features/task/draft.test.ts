import { describe, expect, test } from "bun:test";
import { draftKey, loadDraft, saveDraft } from "./draft";

function memoryStorage() {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => void map.set(key, value),
    removeItem: (key: string) => void map.delete(key),
  };
}

const broken = {
  getItem: () => {
    throw new Error("blocked");
  },
  setItem: () => {
    throw new Error("quota");
  },
  removeItem: () => {
    throw new Error("blocked");
  },
};

/** One browser: a shared store and a store per tab. */
function browser() {
  const shared = memoryStorage();
  return { shared, tab: () => ({ tab: memoryStorage(), shared }) };
}

describe("drafts", () => {
  test("one draft per task", () => {
    const stores = browser().tab();
    expect(saveDraft(stores, "task1", "first")).toBe(true);
    saveDraft(stores, "task2", "second");
    expect(loadDraft(stores, "task1")).toBe("first");
    expect(loadDraft(stores, "task2")).toBe("second");
    expect(stores.tab.map.get(draftKey("task1"))).toBe("first");
  });

  test("each tab keeps its own draft; a tab with none starts from the latest", () => {
    const b = browser();
    const a = b.tab();
    const other = b.tab();
    saveDraft(a, "task1", "draft from tab A");
    saveDraft(other, "task1", "x");
    // A reload of tab A keeps its own draft; the other tab's write does not replace it.
    expect(loadDraft(a, "task1")).toBe("draft from tab A");
    expect(loadDraft(other, "task1")).toBe("x");
    // A new tab has no draft of its own: it gets the latest one written anywhere.
    expect(loadDraft(b.tab(), "task1")).toBe("x");
  });

  test("whitespace alone removes the draft", () => {
    const stores = browser().tab();
    saveDraft(stores, "task1", "text");
    saveDraft(stores, "task1", "  \n ");
    expect(stores.tab.map.has(draftKey("task1"))).toBe(false);
    expect(stores.shared.map.has(draftKey("task1"))).toBe(false);
    expect(loadDraft(stores, "task1")).toBe("");
  });

  test("keeps the text as typed, line breaks included", () => {
    const stores = browser().tab();
    saveDraft(stores, "t", " a\nb ");
    expect(loadDraft(stores, "t")).toBe(" a\nb ");
  });

  test("blocked or full storage never throws", () => {
    expect(loadDraft({ tab: broken, shared: broken }, "task1")).toBe("");
    expect(saveDraft({ tab: broken, shared: broken }, "task1", "x")).toBe(false);
    expect(loadDraft({ tab: null, shared: null }, "task1")).toBe("");
    expect(saveDraft({ tab: null, shared: null }, "task1", "x")).toBe(false);
  });
});
