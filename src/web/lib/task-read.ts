import type { Task } from "@shared/contracts";
import { useEffect } from "react";
import { toastFailure } from "@/ui/failure";
import { api } from "./api";
import { applyLocally } from "./data";

export function hasUnread(task: Task): boolean {
  return task.readState.outputSeq > task.readState.seenSeq;
}

/** Only a visible conversation acknowledges output, through the watermark it opened. */
export function useMarkTaskSeen(task: Task, ready: boolean): void {
  const taskId = task.id;
  const throughSeq = task.readState.outputSeq;
  const seenSeq = task.readState.seenSeq;
  const readRevision = task.readState.revision;
  useEffect(() => {
    if (!ready || throughSeq <= seenSeq) return;
    const markSeen = () => {
      if (document.visibilityState !== "visible" || !document.hasFocus()) return;
      void api.tasks.seen(taskId, throughSeq, readRevision).then(
        (readState) => applyLocally({ t: "task.read", taskId, readState }),
        (error: unknown) => toastFailure("Could not mark the task seen", error),
      );
    };
    markSeen();
    window.addEventListener("focus", markSeen);
    document.addEventListener("visibilitychange", markSeen);
    return () => {
      window.removeEventListener("focus", markSeen);
      document.removeEventListener("visibilitychange", markSeen);
    };
  }, [taskId, throughSeq, seenSeq, readRevision, ready]);
}
