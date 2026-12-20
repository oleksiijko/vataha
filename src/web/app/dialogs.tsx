import { NewTaskDialog } from "@/features/new-task/NewTaskDialog";
import { AddProjectDialog } from "@/features/projects/AddProjectDialog";
import { setCurrentProjectId } from "@/lib/current-project";
import { setDialogs, useDialogs } from "./dialog-store";

/** The app-wide dialogs of `dialog-store.ts`, mounted once in the shell. */
export function AppDialogs() {
  const current = useDialogs();
  return (
    <>
      <NewTaskDialog
        open={current.newTask !== null}
        projectId={current.newTask?.projectId}
        source={current.newTask?.source}
        onOpenChange={(open) => {
          if (!open) setDialogs({ newTask: null });
        }}
      />
      <AddProjectDialog
        open={current.addProject}
        onOpenChange={(open) => setDialogs({ addProject: open })}
        onCreated={(project) => {
          setCurrentProjectId(project.id);
          // An open "New task" gets the new project preselected.
          setDialogs({
            addProject: false,
            newTask: current.newTask ? { ...current.newTask, projectId: project.id } : null,
          });
        }}
      />
    </>
  );
}
