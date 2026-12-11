import { type NewTaskDraft, newTaskDraftSchema } from "@shared/contracts";
import { useSyncExternalStore } from "react";
import { browserStorage, loadDraft, saveDraft } from "@/features/task/draft";

/**
 * Which app-wide dialogs are open. They open from many places (the board, the palette, the
 * `N` shortcut, the project switcher, empty states) and can stack: "Add project" opens over
 * "New task" and hands the new project back to it.
 */
export type DialogsState = {
  /** Open, with the project to preselect if any. */
  newTask: { projectId?: string } | null;
  addProject: boolean;
};

let state: DialogsState = { newTask: null, addProject: false };
const listeners = new Set<() => void>();

export function setDialogs(next: Partial<DialogsState>): void {
  state = { ...state, ...next };
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export const useDialogs = () => useSyncExternalStore(subscribe, () => state);

export const openNewTask = (projectId?: string) =>
  setDialogs({ newTask: projectId ? { projectId } : {} });
export const openAddProject = () => setDialogs({ addProject: true });

/** What was typed and chosen in "New task", kept from close to reopen until the task exists. */
let newTaskDraft: NewTaskDraft | null | undefined;

const DRAFT_ID = "new-task";
const LEGACY_DRAFT_KEY = "vataha.new-task-draft";

export function getNewTaskDraft(): NewTaskDraft | null {
  const stores = browserStorage();
  // Shared drafts from older versions must never seed another tab again.
  stores.shared?.removeItem(LEGACY_DRAFT_KEY);
  if (newTaskDraft !== undefined) return newTaskDraft;
  const stored = loadDraft({ tab: stores.tab, shared: null }, DRAFT_ID);
  newTaskDraft = stored === "" ? null : newTaskDraftSchema.parse(JSON.parse(stored));
  return newTaskDraft;
}
export const saveNewTaskDraft = (draft: NewTaskDraft | null) => {
  newTaskDraft = draft;
  const stores = browserStorage();
  stores.shared?.removeItem(LEGACY_DRAFT_KEY);
  if (
    !saveDraft(
      { tab: stores.tab, shared: null },
      DRAFT_ID,
      draft === null ? "" : JSON.stringify(draft),
    )
  ) {
    throw new Error("The draft could not be saved in this tab.");
  }
};
