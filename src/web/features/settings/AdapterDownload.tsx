import type { Engine } from "@shared/contracts";
import { api } from "@/lib/api";
import { useGuardedAction } from "@/lib/guarded-action";
import { Button } from "@/ui/button";
import { toastFailure } from "@/ui/failure";

/** Shared by engine settings and a task that needs this adapter before it can continue. */
export function AdapterDownload({ engine }: { engine: Engine }) {
  const action = useGuardedAction();
  const adapter = engine.adapter;
  if (!adapter || adapter.state === "ready") return null;
  const downloading = adapter.state === "downloading";
  return (
    <div className="grid gap-2 rounded-md border border-border p-3 text-ui">
      <div
        aria-live="polite"
        className={adapter.state === "error" ? "text-danger-foreground" : "text-muted-foreground"}
      >
        {adapter.message}
        {downloading && adapter.receivedBytes > 0 && (
          <span className="block text-meta">
            {(adapter.receivedBytes / 1_000_000).toFixed(1)} MB
            {adapter.totalBytes
              ? ` of ${(adapter.totalBytes / 1_000_000).toFixed(1)} MB`
              : " received"}
          </span>
        )}
      </div>
      {downloading ? (
        <progress
          aria-label={`${engine.label} adapter download`}
          className="w-full accent-primary"
          max={adapter.totalBytes ?? undefined}
          value={adapter.totalBytes ? adapter.receivedBytes : undefined}
        />
      ) : (
        <Button
          className="w-fit"
          variant="outline"
          disabled={action.busy}
          onClick={() =>
            void action.run(
              async () => {
                // Ordered live frames own progress; this HTTP answer can arrive after failure.
                await api.engines.downloadAdapter(engine.id);
              },
              (error) => toastFailure("Could not start download", error),
            )
          }
        >
          {adapter.state === "error" ? "Retry" : "Download"}
        </Button>
      )}
    </div>
  );
}
