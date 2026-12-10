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
