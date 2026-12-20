import { useMemo, useSyncExternalStore } from "react";
import { browserStorage, loadDraft, saveDraft } from "./draft";

interface DraftState {
  text: string;
  pending: "send" | "upload" | "save" | null;
  failure: string | null;
  saved: boolean;
}

// Requests outlive their composer. Keep the same buffer while a request or a
// view owns it, and retain unsaved text if the browser refused storage.
const drafts = new Map<string, ReturnType<typeof openDraft>>();

function openDraft(key: string, scope: "task" | "room") {
  const storage = browserStorage();
  if (scope === "room") storage.shared = null;
  let state: DraftState = {
    text: loadDraft(storage, key),
    pending: null,
    failure: null,
    saved: true,
  };
  const listeners = new Set<() => void>();

  function release() {
    if (!listeners.size && !state.pending && state.saved && drafts.get(key) === draft) {
      drafts.delete(key);
    }
  }

  function change(next: Partial<DraftState>) {
    state = { ...state, ...next };
    for (const notify of listeners) notify();
  }

  const draft = {
    read: () => state,
    subscribe(notify: () => void) {
      drafts.set(key, draft);
      listeners.add(notify);
      return () => {
        listeners.delete(notify);
        release();
      };
    },
    update(text: string) {
      change({ text, saved: saveDraft(storage, key, text), failure: null });
    },
    begin(pending: NonNullable<DraftState["pending"]>) {
      if (state.pending) return false;
      change({ pending, failure: null });
      return true;
    },
    finish(failure: string | null = null) {
      change({ pending: null, failure });
      release();
    },
  };
  return draft;
}

export function useMessageDraft(scope: "task" | "room", id: string) {
  const key = scope === "room" ? `room.${id}` : id;
  const draft = useMemo(() => drafts.get(key) ?? openDraft(key, scope), [key, scope]);
  const state = useSyncExternalStore(draft.subscribe, draft.read);
  return { ...state, ...draft };
}
