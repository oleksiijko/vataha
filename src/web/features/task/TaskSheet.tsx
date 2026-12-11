import { lazy, Suspense, useEffect, useRef } from "react";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "@/ui/sheet";
import { TaskSkeleton } from "./skeletons";

const TaskChat = lazy(() => import("./TaskPage").then((module) => ({ default: module.TaskChat })));

/** The same task chat as its page, with Escape and Back returning to the plan. */
export function TaskSheet({
  taskId,
  onClose,
  opener,
  onFocusLost,
}: {
  taskId: string | null;
  onClose: () => void;
  opener: HTMLElement | null;
  onFocusLost?: () => boolean;
}) {
  const returnTo = useRef(opener);
  useEffect(() => {
    if (taskId) returnTo.current = opener;
  }, [taskId, opener]);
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
          if (returnTo.current?.isConnected) {
            event.preventDefault();
            returnTo.current.focus({ preventScroll: true });
          } else if (onFocusLost?.()) {
            event.preventDefault();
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
