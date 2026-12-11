import { type NewTaskDraft, newTaskDraftSchema } from "@shared/contracts";
import { useSyncExternalStore } from "react";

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
let newTaskDraft: NewTaskDraft | null = null;

const DRAFT_KEY = "vataha.new-task-draft";
let draftLoaded = false;

export function getNewTaskDraft(): NewTaskDraft | null {
  if (draftLoaded) return newTaskDraft;
  const stored = localStorage.getItem(DRAFT_KEY);
  newTaskDraft = stored === null ? null : newTaskDraftSchema.parse(JSON.parse(stored));
  draftLoaded = true;
  return newTaskDraft;
}
export const saveNewTaskDraft = (draft: NewTaskDraft | null) => {
  newTaskDraft = draft;
  draftLoaded = true;
  if (draft === null) localStorage.removeItem(DRAFT_KEY);
  else localStorage.setItem(DRAFT_KEY, JSON.stringify(draft));
};
