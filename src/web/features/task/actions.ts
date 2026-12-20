import type { Task, UnsavedWork } from "@shared/contracts";
import { useCallback, useMemo, useState } from "react";
import { useNavigate } from "react-router";
import { toast } from "sonner";
import { api, unsavedWorkOf } from "@/lib/api";
import { applyLocally, queryClient, reloadAfterConflict, STATE_KEY, useRoom } from "@/lib/data";
import { useGuardedAction } from "@/lib/guarded-action";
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
  const [activeAction, setActiveAction] = useState<TaskAction | null>(null);
  const guard = useGuardedAction();
  const busy = guard.busy ? activeAction : null;
  const [deleteState, setDeleteState] = useState<DeleteState>(null);

  const perform = useCallback(
    async (action: TaskAction, failure: string, call: () => Promise<unknown>): Promise<boolean> => {
      let succeeded = false;
      await guard.run(
        async () => {
          setActiveAction(action);
          await call();
          succeeded = true;
        },
        async (error) => {
          toastFailure(failure, error);
          await reloadAfterConflict(error, queryClient, { queryKey: STATE_KEY });
        },
      );
      return succeeded;
    },
    [guard.run],
  );

  const taskId = task?.id ?? "";
  const roomId = task?.roomId ?? null;
  const room = useRoom(roomId ?? undefined).data;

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
    () =>
      perform("done", "Could not mark the task done", () =>
        api.tasks.markDone(taskId, task?.revision ?? 0),
      ),
    [perform, taskId, task?.revision],
  );
  const archive = useCallback(async () => {
    if (await perform("archive", "Could not archive the task", () => api.tasks.archive(taskId))) {
      toast("Task archived");
    }
  }, [perform, taskId]);
  const resumeRoom = useCallback(
    () =>
      perform("resume-room", "Could not resume the room", async () => {
        if (!room) throw new Error("The room could not be loaded. Reload and try again.");
        applyLocally({ t: "room.updated", room: await api.rooms.resume(room.id, room.revision) });
      }),
    [perform, room],
  );
  const rename = useCallback(
    (title: string) =>
      perform("rename", "Could not rename the task", () => api.tasks.update(taskId, { title })),
    [perform, taskId],
  );

  /** Deletes; a refusal for unsaved work moves the dialog to its second step. */
  const remove = useCallback(
    async (force: boolean) => {
      await guard.run(
        async () => {
          setActiveAction("delete");
          await api.tasks.remove(taskId, { force });
          setDeleteState(null);
          toast("Task deleted");
          if (onDeleted) onDeleted();
          else navigate("/board");
        },
        (error) => {
          const work = force ? null : unsavedWorkOf(error);
          if (work) setDeleteState({ step: "refused", work });
          else toastFailure("Could not delete the task", error);
        },
      );
    },
    [navigate, taskId, onDeleted, guard.run],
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
