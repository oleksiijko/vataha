// An unsent message survives a reload. Each tab keeps its own draft per task (sessionStorage,
// kept across a reload of that tab); the latest draft written in any tab is also kept in
// localStorage, and fills only a tab that opens with no draft of its own.

type DraftStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

export type DraftStores = { tab: DraftStorage | null; shared: DraftStorage | null };

const PREFIX = "vataha.draft.";
export const draftKey = (taskId: string) => `${PREFIX}${taskId}`;

function read(storage: DraftStorage | null, key: string): string | null {
  try {
    return storage?.getItem(key) ?? null;
  } catch {
    return null;
  }
}

function write(storage: DraftStorage | null, key: string, text: string): boolean {
  if (!storage) return false;
  try {
    if (text.trim() === "") storage.removeItem(key);
    else storage.setItem(key, text);
    return true;
  } catch {
    return false;
  }
}

/** This tab's draft, else the latest one from any tab, else "" (also when storage is blocked). */
export function loadDraft(stores: DraftStores, taskId: string): string {
  const key = draftKey(taskId);
  return read(stores.tab, key) ?? read(stores.shared, key) ?? "";
}

/**
 * Saves the draft for this tab and as the latest; whitespace alone removes it. Returns false
 * when this tab's storage refused (full or blocked), so the caller keeps the text in memory.
 */
export function saveDraft(stores: DraftStores, taskId: string, text: string): boolean {
  const key = draftKey(taskId);
  write(stores.shared, key, text);
  return write(stores.tab, key, text);
}

/** The browser's stores, each null when the browser blocks it. */
export function browserStorage(): DraftStores {
  const open = (get: () => Storage): DraftStorage | null => {
    try {
      return get();
    } catch {
      return null;
    }
  };
  return { tab: open(() => window.sessionStorage), shared: open(() => window.localStorage) };
}
