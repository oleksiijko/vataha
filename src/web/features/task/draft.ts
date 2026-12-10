// An unsent message survives a reload: one draft per task in localStorage.

type DraftStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

const PREFIX = "vataha.draft.";
export const draftKey = (taskId: string) => `${PREFIX}${taskId}`;

/** The saved draft, or "" when there is none or storage is blocked. */
export function loadDraft(storage: DraftStorage | null, taskId: string): string {
  try {
    return storage?.getItem(draftKey(taskId)) ?? "";
  } catch {
    return "";
  }
}

/**
 * Saves the draft; whitespace alone removes it. Returns false when storage refused (full or
 * blocked), so the caller can keep the text in memory only.
 */
export function saveDraft(storage: DraftStorage | null, taskId: string, text: string): boolean {
  if (!storage) return false;
  try {
    if (text.trim() === "") storage.removeItem(draftKey(taskId));
    else storage.setItem(draftKey(taskId), text);
    return true;
  } catch {
    return false;
  }
}

/** localStorage when the browser allows it. */
export function browserStorage(): DraftStorage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}
