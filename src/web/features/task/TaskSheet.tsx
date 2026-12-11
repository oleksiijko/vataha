import { lazy, Suspense } from "react";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "@/ui/sheet";
import { TaskSkeleton } from "./skeletons";

const TaskChat = lazy(() => import("./TaskPage").then((module) => ({ default: module.TaskChat })));

/** The same task chat as its page, with Escape and Back returning to the plan. */
export function TaskSheet({
  taskId,
  onClose,
  opener,
}: {
  taskId: string | null;
  onClose: () => void;
  opener: HTMLElement | null;
}) {
  return (
    <Sheet
      open={taskId !== null}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <SheetContent
        className="w-[800px] gap-0 overflow-hidden p-0"
        showCloseButton={false}
        onCloseAutoFocus={(event) => {
          if (opener?.isConnected) {
            event.preventDefault();
            opener.focus({ preventScroll: true });
          }
        }}
      >
        <SheetTitle className="sr-only">Task chat</SheetTitle>
        <SheetDescription className="sr-only">
          Conversation, actions and task details.
        </SheetDescription>
        <Suspense fallback={<TaskSkeleton />}>
          {taskId && <TaskChat taskId={taskId} onClose={onClose} />}
        </Suspense>
      </SheetContent>
    </Sheet>
  );
}
