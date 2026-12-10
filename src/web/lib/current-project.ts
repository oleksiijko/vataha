import type { Project } from "@shared/contracts";
import { useSyncExternalStore } from "react";
import { useProjects } from "./data";

/** The project chosen in the sidebar switcher, remembered on this device. */
const STORAGE_KEY = "vataha.project";
const listeners = new Set<() => void>();

function read(): string | null {
  try {
    return localStorage.getItem(STORAGE_KEY);
  } catch {
    return null;
  }
}

let chosen = read();

export function setCurrentProjectId(id: string): void {
  chosen = id;
  try {
    localStorage.setItem(STORAGE_KEY, id);
  } catch {
    // Storage can be blocked; the choice then lasts until the page is closed.
  }
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** The chosen project, or the first one when the choice is gone; null with no projects. */
export function useCurrentProject(): Project | null {
  const id = useSyncExternalStore(subscribe, () => chosen);
  const projects = useProjects().data ?? [];
  return projects.find((project) => project.id === id) ?? projects[0] ?? null;
}
