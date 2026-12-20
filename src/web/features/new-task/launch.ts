import type { NewTask, State } from "@shared/contracts";
import { useQuery } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { applyLocally } from "@/lib/data";
import { toastFailure } from "@/ui/failure";

/** The agent the core would pick too: the last one used, else the only or first one. */
export function defaultAgent(state: State | undefined): string {
  if (!state) return "";
  const exists = new Set(state.agents.map((agent) => agent.id));
  const last = [...state.tasks]
    .sort((a, b) => b.createdAt - a.createdAt)
    .find((task) => task.agentId !== null && exists.has(task.agentId));
  return last?.agentId ?? state.agents[0]?.id ?? "";
}

export function useTaskWorkspace(projectId: string) {
  const branches = useQuery({
    queryKey: ["project-branches", projectId],
    queryFn: ({ signal }) => api.projects.branches(projectId, signal),
    enabled: projectId !== "",
    staleTime: 30_000,
  });
  // A folder without commits cannot have a worktree either; unknown leaves it to the core.
  const isRepo = branches.data
    ? branches.data.current !== null || branches.data.branches.length > 0
    : null;
  return { branches, isRepo };
}

// Creation and launch are separate operations. A failed launch still leaves a real task to open.
export async function createTask(input: NewTask, start: boolean) {
  const task = await api.tasks.create(input);
  applyLocally({ t: "task.updated", task });
  let started = false;
  // A retry can return a Task that has already started or was edited elsewhere.
  if (
    input.creationKey &&
    (task.status !== "todo" ||
      task.archivedAt !== null ||
      task.prompt !== input.prompt ||
      task.agentId !== input.agentId)
  ) {
    return { task, started: false };
  }
  if (start) {
    const ids = [task.id, ...(task.linkedTaskIds ?? [])];
    const results = await Promise.allSettled(ids.map((id) => api.tasks.start(id)));
    for (const result of results) {
      if (result.status === "fulfilled") {
        applyLocally({ t: "task.updated", task: result.value });
      } else {
        toastFailure(
          input.additionalProjectIds?.length
            ? "A linked task did not start. Open its project to retry"
            : "The task was created but did not start",
          result.reason,
        );
      }
    }
    started = results.every((result) => result.status === "fulfilled");
  }
  return { task, started };
}
