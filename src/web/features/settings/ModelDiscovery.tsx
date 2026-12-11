import type { Engine } from "@shared/contracts";
import { RefreshCwIcon } from "lucide-react";
import { useState } from "react";
import { api } from "@/lib/api";
import { applyLocally } from "@/lib/data";
import { describeFailure, type Failure } from "@/lib/failure";
import { useGuardedAction } from "@/lib/guarded-action";
import { Button } from "@/ui/button";
import { FailureMessage } from "@/ui/failure";
import { Hint } from "@/ui/help";

/** The same discovery explanation and action beside both model pickers. */
export function ModelDiscovery({ engine }: { engine: Engine }) {
  const action = useGuardedAction();
  const [failure, setFailure] = useState<Failure | null>(null);
  const unknown = engine.models.length === 0;
  return (
    <div className="grid gap-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 text-meta text-muted-foreground">
          <span>
            {unknown
              ? "Models not known yet"
              : engine.modelDiscovery?.source === "curated"
                ? "Suggested models"
                : "Models from this account"}
          </span>
          <Hint label="How models are learned">
            Vataha asks this account for models when its status changes, when you refresh, and when
            a task starts. Some engines do not publish a list; their default still works. Suggested
            models come from Vataha's catalog and may not be available to every account.
          </Hint>
        </div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={action.busy || !engine.status?.installed}
          onClick={() =>
            void action.run(
              async () => {
                setFailure(null);
                const refreshed = await api.engines.refreshModels(engine.id);
                applyLocally({ t: "engine.updated", engine: refreshed });
              },
              (error) => setFailure(describeFailure(error)),
            )
          }
        >
          <RefreshCwIcon className={action.busy ? "motion-safe:animate-spin" : undefined} />
          {action.busy ? "Refreshing…" : "Refresh models"}
        </Button>
      </div>
      {!engine.status?.installed && (
        <span className="text-meta text-muted-foreground">
          Install and check the engine to refresh models.
        </span>
      )}
      {(failure || engine.modelDiscovery?.problem) && (
        <div role="alert" className="text-ui text-danger-foreground">
          <FailureMessage
            failure={failure ?? { message: engine.modelDiscovery?.problem ?? "", details: null }}
          />
        </div>
      )}
    </div>
  );
}
