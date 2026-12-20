import type { State } from "@shared/contracts";

export const HOME_DRAFT = "setup";
export const GET_STARTED_SETTING = "getStartedDismissed";
export function getStartedProgress(state: Pick<State, "engines" | "projects" | "tasks">) {
  return [
    {
      id: "engine",
      label: "Install an engine",
      done: state.engines.some((engine) => engine.status?.installed === true),
    },
    { id: "project", label: "Add a project", done: state.projects.length > 0 },
    { id: "task", label: "Create a task", done: state.tasks.length > 0 },
  ] as const;
}

/** Both public entry links are supported; existing unsent work stays above the new request. */
export function prefillDraft(draft: string, params: URLSearchParams): string {
  const prompt = params.get("describe") ?? params.get("prompt");
  if (!prompt?.trim() || draft === prompt || draft.endsWith(`\n${prompt}`)) return draft;
  return draft.trim() ? `${draft}\n${prompt}` : prompt;
}
