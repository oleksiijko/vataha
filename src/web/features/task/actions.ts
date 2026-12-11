import type { Task, UnsavedWork } from "@shared/contracts";
import { useCallback, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router";
import { toast } from "sonner";
import { api, unsavedWorkOf } from "@/lib/api";
import { toastFailure } from "@/ui/failure";

export type TaskAction =
  | "start"
  | "stop"
  | "continue"
  | "done"
  | "archive"
  | "delete"
  | "rename"
  | "resume-room"
  | "send"
  | "answer";

/** Why a task cannot be deleted without losing work, as the dialog shows it. */
export type DeleteState = { step: "confirm" } | { step: "refused"; work: UnsavedWork } | null;

/**
 * Every action of the task page. Each one shows its own failure as a toast with the core's
 * reason; `busy` names the action in flight so its button can say so.
 */
export function useTaskActions(task: Task | null, onDeleted?: () => void) {
  const navigate = useNavigate();
  const [busy, setBusy] = useState<TaskAction | null>(null);
  const [deleteState, setDeleteState] = useState<DeleteState>(null);
  const busyRef = useRef<TaskAction | null>(null);

  const perform = useCallback(
    async (action: TaskAction, failure: string, call: () => Promise<unknown>): Promise<boolean> => {
      if (busyRef.current === action) return false;
      busyRef.current = action;
      setBusy(action);
      try {
        await call();
        return true;
      } catch (error) {
        toastFailure(failure, error);
        return false;
      } finally {
        busyRef.current = null;
        setBusy(null);
      }
    },
    [],
  );

  const taskId = task?.id ?? "";
  const roomId = task?.roomId ?? null;

  const start = useCallback(
    () => perform("start", "Could not start the task", () => api.tasks.start(taskId)),
    [perform, taskId],
  );
  const stop = useCallback(
    () => perform("stop", "Could not stop the agent", () => api.tasks.stop(taskId)),
    [perform, taskId],
  );
  const resume = useCallback(
    () => perform("continue", "Could not continue the task", () => api.tasks.resume(taskId)),
    [perform, taskId],
  );
  const markDone = useCallback(
    () => perform("done", "Could not mark the task done", () => api.tasks.markDone(taskId)),
    [perform, taskId],
  );
  const archive = useCallback(async () => {
    if (await perform("archive", "Could not archive the task", () => api.tasks.archive(taskId))) {
      toast("Task archived");
    }
  }, [perform, taskId]);
  const resumeRoom = useCallback(
    () =>
      perform("resume-room", "Could not resume the room", async () => {
        if (!roomId) throw new Error("The task is not in a room.");
        await api.rooms.resume(roomId);
      }),
    [perform, roomId],
  );
  const rename = useCallback(
    (title: string) =>
      perform("rename", "Could not rename the task", () => api.tasks.update(taskId, { title })),
    [perform, taskId],
  );

  /** Deletes; a refusal for unsaved work moves the dialog to its second step. */
  const remove = useCallback(
    async (force: boolean) => {
      if (busyRef.current === "delete") return;
      busyRef.current = "delete";
      setBusy("delete");
      try {
        await api.tasks.remove(taskId, { force });
        setDeleteState(null);
        toast("Task deleted");
        if (onDeleted) onDeleted();
        else navigate("/board");
      } catch (error) {
        const work = force ? null : unsavedWorkOf(error);
        if (work) setDeleteState({ step: "refused", work });
        else toastFailure("Could not delete the task", error);
      } finally {
        busyRef.current = null;
        setBusy(null);
      }
    },
    [navigate, taskId, onDeleted],
  );

  // Stable while nothing changes, so page commands built from it are not rebuilt per delta.
  return useMemo(
    () => ({
      busy,
      start,
      stop,
      resume,
      markDone,
      archive,
      resumeRoom,
      rename,
      remove,
      deleteState,
      setDeleteState,
      perform,
    }),
    [
      busy,
      start,
      stop,
      resume,
      markDone,
      archive,
      resumeRoom,
      rename,
      remove,
      deleteState,
      perform,
    ],
  );
}

export type TaskActions = ReturnType<typeof useTaskActions>;
