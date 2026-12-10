import { useParams } from "react-router";
import { useTask } from "@/lib/data";
import { PageHeader } from "@/ui/layout";
import { EmptyState } from "@/ui/states";
import { StatusGlyph } from "@/ui/status";

/** A task's chat and changes. Placeholder until the feature lands. */
export function TaskPage() {
  const { taskId } = useParams();
  const task = useTask(taskId).data;
  return (
    <>
      <PageHeader
        title={
          task ? (
            <span className="flex items-center gap-2">
              <StatusGlyph status={task.status} attention={task.attention} />
              {task.title}
            </span>
          ) : (
            "Task"
          )
        }
      />
      <EmptyState headline={task ? "No messages yet" : "Task not found"} />
    </>
  );
}
