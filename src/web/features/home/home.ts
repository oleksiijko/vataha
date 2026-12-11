import type { State } from "@shared/contracts";

export const HOME_DRAFT = "setup";
export const GET_STARTED_SETTING = "getStartedDismissed";
export const SUGGESTIONS = [
  { label: "Set up a project", prompt: "Help me set up a project and choose an agent for it." },
  { label: "Break down a goal", prompt: "Help me break down a goal into small, testable tasks." },
  { label: "Build a flow", prompt: "Create a flow that plans, builds, and reviews a change." },
] as const;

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
