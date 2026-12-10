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

describe("drafts", () => {
  test("one draft per task", () => {
    const storage = memoryStorage();
    expect(saveDraft(storage, "task1", "first")).toBe(true);
    saveDraft(storage, "task2", "second");
    expect(loadDraft(storage, "task1")).toBe("first");
    expect(loadDraft(storage, "task2")).toBe("second");
    expect(storage.map.get(draftKey("task1"))).toBe("first");
  });

  test("whitespace alone removes the draft", () => {
    const storage = memoryStorage();
    saveDraft(storage, "task1", "text");
    saveDraft(storage, "task1", "  \n ");
    expect(storage.map.has(draftKey("task1"))).toBe(false);
    expect(loadDraft(storage, "task1")).toBe("");
  });

  test("keeps the text as typed, line breaks included", () => {
    const storage = memoryStorage();
    saveDraft(storage, "t", " a\nb ");
    expect(loadDraft(storage, "t")).toBe(" a\nb ");
  });

  test("blocked or full storage never throws", () => {
    expect(loadDraft(broken, "task1")).toBe("");
    expect(saveDraft(broken, "task1", "x")).toBe(false);
    expect(loadDraft(null, "task1")).toBe("");
    expect(saveDraft(null, "task1", "x")).toBe(false);
  });
});
