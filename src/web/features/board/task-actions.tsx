import type { Task, UnsavedWork } from "@shared/contracts";
import { useState } from "react";
import { toast } from "sonner";
import { api, unsavedWorkOf } from "@/lib/api";
import { applyLocally, queryClient, reloadAfterConflict, STATE_KEY } from "@/lib/data";
import { describeFailure, type Failure } from "@/lib/failure";
import { Button } from "@/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/ui/dialog";
import { FailureMessage, toastFailure } from "@/ui/failure";
import { Truncated } from "@/ui/layout";

export type TaskCommand = "start" | "stop" | "resume" | "markDone" | "archive";

const FAILED: Record<TaskCommand, string> = {
  start: "Could not start the task",
  stop: "Could not stop the task",
  resume: "Could not continue the task",
  markDone: "Could not mark the task done",
  archive: "Could not archive the task",
};

/**
 * Runs a task action, folds the answer into the store and reports a refusal in a toast.
 * `failure` names the control that was pressed when it is not the default ("Retry").
 */
export async function runTaskCommand(
  task: Task,
  command: TaskCommand,
  failure: string = FAILED[command],
): Promise<boolean> {
  try {
    const next =
      command === "markDone"
        ? await api.tasks.markDone(task.id, task.revision)
        : await api.tasks[command](task.id);
    applyLocally({ t: "task.updated", task: next });
    if (command === "archive") {
      toast("Task archived", { description: task.title });
    }
    return true;
  } catch (error) {
    toastFailure(failure, error);
    try {
      await reloadAfterConflict(error, queryClient, { queryKey: STATE_KEY });
    } catch (reloadError) {
      toastFailure("Could not reload the tasks", reloadError);
    }
    return false;
  }
}

const plural = (count: number, one: string, many = `${one}s`) =>
  `${count} ${count === 1 ? one : many}`;

/** "2 commits and 3 files", leaving out what is zero. */
export function lossSummary(work: Pick<UnsavedWork, "unmergedCommits" | "uncommittedFiles">) {
  const parts = [
    work.unmergedCommits.length > 0 && plural(work.unmergedCommits.length, "commit"),
    work.uncommittedFiles.length > 0 && plural(work.uncommittedFiles.length, "changed file"),
  ].filter((part): part is string => typeof part === "string");
  return parts.join(" and ");
}

/** The longest list shown before "and N more". */
const LIST_MAX = 6;

/**
 * Deleting a task, in up to two steps: confirm, and — when the core refuses because the
 * task's copy holds work that exists nowhere else — what would be lost, with "Delete anyway".
 */
export function DeleteTaskDialog({
  task,
  returnFocusTo,
  onFocusLost,
  onClose,
}: {
  task: Task | null;
  /** Where focus goes when the dialog closes and the task is still there (its card). */
  returnFocusTo?: HTMLElement | null;
  /** Called when that card is gone; true when it put focus somewhere near it. */
  onFocusLost?: () => boolean;
  onClose: () => void;
}) {
  return (
    <Dialog open={task !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        className="max-w-md"
        data-testid="delete-task-dialog"
        onCloseAutoFocus={(event) => {
          if (returnFocusTo?.isConnected) {
            event.preventDefault();
            returnFocusTo.focus();
          } else if (onFocusLost?.()) {
            event.preventDefault();
          }
        }}
      >
        {task && <DeleteSteps key={task.id} task={task} onClose={onClose} />}
      </DialogContent>
    </Dialog>
  );
}

function DeleteSteps({ task, onClose }: { task: Task; onClose: () => void }) {
  const [unsaved, setUnsaved] = useState<UnsavedWork | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState<Failure | null>(null);

  const remove = async (force: boolean) => {
    setDeleting(true);
    setError(null);
    try {
      await api.tasks.remove(task.id, { force });
      applyLocally({ t: "task.removed", taskId: task.id });
      onClose();
      toast("Task deleted", { description: task.title });
    } catch (caught) {
      const work = force ? null : unsavedWorkOf(caught);
      if (work) setUnsaved(work);
      else setError(describeFailure(caught));
    } finally {
      setDeleting(false);
    }
  };

  if (unsaved) {
    const lost = lossSummary(unsaved);
    return (
      <>
        <DialogHeader>
          <DialogTitle>Delete anyway?</DialogTitle>
          <DialogDescription>
            This task's copy holds work that is not in the project yet. Deleting it loses{" "}
            {lost || "that work"} for good.
          </DialogDescription>
        </DialogHeader>
        <div className="grid max-h-64 gap-3 overflow-y-auto text-ui">
          {unsaved.unmergedCommits.length > 0 && (
            <LossList
              title="Commits not merged"
              items={unsaved.unmergedCommits.map((commit) => ({
                key: commit.sha,
                label: commit.subject,
                note: commit.sha.slice(0, 7),
              }))}
            />
          )}
          {unsaved.uncommittedFiles.length > 0 && (
            <LossList
              title="Changes not committed"
              items={unsaved.uncommittedFiles.map((file) => ({ key: file, label: file }))}
              mono
            />
          )}
        </div>
        {error && (
          <div role="alert" className="text-ui text-danger-foreground">
            <FailureMessage failure={error} />
          </div>
        )}
        <DialogFooter>
          <Button variant="ghost" size="lg" onClick={onClose}>
            Keep the task
          </Button>
          <Button variant="destructive" size="lg" disabled={deleting} onClick={() => remove(true)}>
            {deleting ? "Deleting…" : "Delete anyway"}
          </Button>
        </DialogFooter>
      </>
    );
  }

  return (
    <>
      <DialogHeader>
        <DialogTitle>Delete this task?</DialogTitle>
        <DialogDescription>
          “{task.title}” and its conversation are removed. This cannot be undone.
        </DialogDescription>
      </DialogHeader>
      {error && (
        <div role="alert" className="text-ui text-danger-foreground">
          <FailureMessage failure={error} />
        </div>
      )}
      <DialogFooter>
        <Button variant="ghost" size="lg" onClick={onClose}>
          Cancel
        </Button>
        <Button variant="destructive" size="lg" disabled={deleting} onClick={() => remove(false)}>
          {deleting ? "Deleting…" : "Delete"}
        </Button>
      </DialogFooter>
    </>
  );
}

function LossList({
  title,
  items,
  mono = false,
}: {
  title: string;
  items: readonly { key: string; label: string; note?: string }[];
  mono?: boolean;
}) {
  const shown = items.slice(0, LIST_MAX);
  const more = items.length - shown.length;
  return (
    <section className="grid gap-1">
      <h3 className="font-medium text-meta text-muted-foreground">{title}</h3>
      <ul className="grid gap-0.5 rounded-md bg-surface-2 p-2">
        {shown.map((item) => (
          <li key={item.key} className="flex min-w-0 items-baseline gap-2">
            <Truncated className={mono ? "min-w-0 font-mono text-mono" : "min-w-0"}>
              {item.label}
            </Truncated>
            {item.note && (
              <span className="shrink-0 font-mono text-mono text-muted-foreground">
                {item.note}
              </span>
            )}
          </li>
        ))}
        {more > 0 && <li className="text-muted-foreground">and {more} more</li>}
      </ul>
    </section>
  );
}
