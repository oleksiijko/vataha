import { useEffect, useRef } from "react";
import { useNavigate } from "react-router";
import { useCurrentProject } from "@/lib/current-project";
import { Segmented } from "@/ui/segmented";

const key = (projectId: string) => `vataha.board-view.${projectId}`;

export function preferredBoardView(projectId: string): "board" | "floor" {
  try {
    return localStorage.getItem(key(projectId)) === "floor" ? "floor" : "board";
  } catch {
    return "board";
  }
}

export function rememberBoardView(projectId: string, view: "board" | "floor") {
  try {
    localStorage.setItem(key(projectId), view);
  } catch {
    /* A blocked browser store leaves navigation usable without persistence. */
  }
}

export function BoardFloorSwitch({ view }: { view: "board" | "floor" }) {
  const project = useCurrentProject();
  const navigate = useNavigate();
  const projectId = project?.id;
  const previousProject = useRef(projectId);
  useEffect(() => {
    const previous = previousProject.current;
    previousProject.current = projectId;
    if (previous && projectId && previous !== projectId) {
      const preferred = preferredBoardView(projectId);
      if (preferred !== view) navigate(`/${preferred}`, { replace: true });
    }
  }, [projectId, view, navigate]);
  return (
    <Segmented
      label="Board view"
      size="title"
      options={[
        { value: "board", label: "Board" },
        { value: "floor", label: "Floor" },
      ]}
      value={view}
      onValueChange={(next) => {
        if (project) rememberBoardView(project.id, next);
        navigate(`/${next}`);
      }}
    />
  );
}
