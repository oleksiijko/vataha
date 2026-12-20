import type { Task } from "@shared/contracts";
import { AUTO_RESUME_MAX } from "@shared/provider-limit";
import { useMutation } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { applyLocally, queryClient, reloadAfterConflict, STATE_KEY } from "@/lib/data";
import { describeFailure } from "@/lib/failure";
import { useNow } from "@/lib/time";
import { Button } from "@/ui/button";
import { FailureMessage } from "@/ui/failure";

export function AutoResumeNotice({ task }: { task: Task }) {
  const state = task.autoResume;
  const now = useNow(state?.at ? 1000 : null);
  const cancel = useMutation({
    mutationFn: () => api.tasks.cancelAutoResume(task.id, task.revision),
    onSuccess: (next) => applyLocally({ t: "task.updated", task: next }),
    onError: (error) => reloadAfterConflict(error, queryClient, { queryKey: STATE_KEY }),
  });
  if (!state || state.at === null || task.archivedAt !== null) return null;
  const seconds = Math.max(0, Math.ceil((state.at - now) / 1000));
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-warning/10 px-4 py-2 text-ui">
      <div className="min-w-0">
        <p>
          Auto-resume in {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, "0")} ·{" "}
          {state.attempts + 1}/{AUTO_RESUME_MAX}
        </p>
        <p className="text-meta text-muted-foreground">
          {new Date(state.at).toLocaleString()} ·{" "}
          {state.source === "delay"
            ? "Configured delay; engine gave no reset time"
            : "Engine reset time"}
        </p>
        {cancel.error && (
          <div role="alert" className="text-danger-foreground">
            <FailureMessage failure={describeFailure(cancel.error)} />
          </div>
        )}
      </div>
      <Button
        variant="outline"
        size="sm"
        disabled={cancel.isPending}
        onClick={() => cancel.mutate()}
      >
        {cancel.isPending ? "Cancelling…" : "Cancel auto-resume"}
      </Button>
    </div>
  );
}
