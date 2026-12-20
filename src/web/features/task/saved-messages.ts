import type { SavedMessageAction, SavedMessages } from "@shared/composer";
import type { Task } from "@shared/contracts";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { api } from "@/lib/api";
import { readAgain, reloadAfterConflict } from "@/lib/data";
import { describeFailure, type Failure } from "@/lib/failure";
import { subscribe } from "@/lib/live";

export function messageSendReason(task: Task): string | null {
  if (task.archivedAt !== null) return "The task is archived.";
  if (task.kind === "flow") return "Open a step to send a message.";
  if (
    task.status === "todo" ||
    (!task.worktreePath && task.isolation === "worktree" && task.status === "working")
  )
    return "Start the task to send messages";
  if (task.attention?.kind === "question" || task.attention?.kind === "permission")
    return "Answer the pending request first.";
  return null;
}

export function useSavedMessages(taskId: string) {
  const client = useQueryClient();
  const key = ["saved-messages", taskId];
  const query = useQuery({
    queryKey: key,
    queryFn: async ({ signal }) => {
      const received = await api.tasks.savedMessages(taskId, signal);
      const known = client.getQueryData<SavedMessages>(["saved-messages", taskId]);
      return known && known.revision > received.revision ? known : received;
    },
  });
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<Failure | null>(null);
  useEffect(
    () =>
      subscribe((frame) => {
        if (frame.t !== "saved.messages.updated" || frame.taskId !== taskId) return;
        const known = client.getQueryData<SavedMessages>(["saved-messages", taskId]);
        if (!known || known.revision < frame.revision)
          void readAgain(client, { queryKey: ["saved-messages", taskId] });
      }),
    [client, taskId],
  );
  async function write(action: SavedMessageAction): Promise<boolean> {
    if (busy) return false;
    setBusy(true);
    setFailure(null);
    try {
      const saved = await api.tasks.writeSavedMessage(taskId, action);
      client.setQueryData<SavedMessages>(key, (known) =>
        known && known.revision > saved.revision ? known : saved,
      );
      return true;
    } catch (error) {
      setFailure(describeFailure(error));
      await Promise.all([
        reloadAfterConflict(error, client, { queryKey: key }),
        reloadAfterConflict(error, client, { queryKey: ["state"] }),
      ]);
      return false;
    } finally {
      setBusy(false);
    }
  }
  return { ...query, busy, failure, write };
}
