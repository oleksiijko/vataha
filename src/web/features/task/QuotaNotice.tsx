import type { Agent, Task } from "@shared/contracts";
import { quotaWarning } from "@shared/quota";
import { X } from "lucide-react";
import { useState } from "react";
import { useEngines } from "@/lib/data";
import { relativeTime, useNow } from "@/lib/time";
import { Button } from "@/ui/button";
import { TaskLaunchButton } from "./TaskLaunchDetails";

export function QuotaNotice({ task, agent }: { task: Task; agent: Agent | null }) {
  const engineId = task.launch?.engineId ?? agent?.engineId;
  const engine = useEngines().data?.find((entry) => entry.id === engineId);
  const quota = engine?.quota;
  const now = useNow(quota ? 30_000 : null);
  const [dismissed, setDismissed] = useState("");
  if (!quota || !engine || engine.enabled === false) return null;
  const warning = quotaWarning(quota, Math.max(now, Date.now()));
  if (!warning) return null;
  // Each reported reset opens a new warning window. Without a reset, dismiss only this snapshot.
  const period = JSON.stringify([
    engine.id,
    warning.poolId,
    warning.meterId,
    warning.resetsAt ?? quota.checkedAt,
  ]);
  const key = `vataha.quota.${engine.id}`;
  if (dismissed === period) return null;
  try {
    if (sessionStorage.getItem(key) === period) return null;
  } catch {
    // Storage may be unavailable. The current task still remembers the dismissal.
  }
  const dismiss = () => {
    setDismissed(period);
    try {
      sessionStorage.setItem(key, period);
    } catch (error) {
      console.warn("[quota] Dismissed for this task only", error);
    }
  };
  return (
    <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-border bg-warning/10 px-3 py-2 text-ui md:px-4">
      <div className="min-w-0 flex-1 basis-48 break-words">
        <p role="status" className="font-medium">
          {engine.label} · {Math.floor(warning.percent)}% of {warning.label} quota used
        </p>
        <p className="text-meta text-muted-foreground">
          {warning.resetsAt === null
            ? "Reset time unavailable"
            : `Resets ${new Date(warning.resetsAt).toLocaleString()}`}{" "}
          · Updated {relativeTime(quota.checkedAt, now)}
        </p>
      </div>
      {task.launch && !task.parentTaskId && task.kind === "single" && (
        <TaskLaunchButton task={task} agent={agent} chooseAgent />
      )}
      <Button size="sm" variant="ghost" aria-label="Dismiss quota warning" onClick={dismiss}>
        <X />
      </Button>
    </div>
  );
}
