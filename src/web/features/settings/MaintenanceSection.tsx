import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { api } from "@/lib/api";
import { SETTINGS_KEY, useSettings } from "@/lib/data";
import { describeFailure } from "@/lib/failure";
import { Button } from "@/ui/button";
import { ConfirmDialog } from "@/ui/confirm-dialog";
import { FailureMessage } from "@/ui/failure";
import { Hint } from "@/ui/help";
import { Input } from "@/ui/input";
import { Skeleton } from "@/ui/skeleton";
import { SectionHeader, SettingGroup, SettingRow } from "./parts";

const STATS_KEY = ["database-stats"];
const megabytes = (bytes: number) => `${(bytes / 1024 / 1024).toFixed(1)} MB`;

export function MaintenanceSection() {
  const settings = useSettings();
  const client = useQueryClient();
  const stats = useQuery({
    queryKey: STATS_KEY,
    queryFn: ({ signal }) => api.database.stats(signal),
  });
  const [draft, setDraft] = useState<string | null>(null);
  const [confirm, setConfirm] = useState(false);
  const save = useMutation({
    mutationFn: () =>
      api.settings.set("archivedHistoryRetentionDays", {
        value: draft === "off" ? "off" : Number(draft),
        expectedRevision: settings.data?.revision ?? 0,
      }),
    onSuccess: (next) => {
      client.setQueryData(SETTINGS_KEY, next);
      setDraft(null);
      void stats.refetch();
    },
    onError: () => {
      void settings.refetch();
    },
  });
  const error = save.error ?? settings.error ?? stats.error;
  return (
    <section aria-labelledby="settings-maintenance">
      <SectionHeader id="settings-maintenance" title="Maintenance" />
      <SettingGroup>
        <SettingRow
          label={
            <label htmlFor="retention-days">
              Archived history{" "}
              <Hint label="About archived history">
                After this many days, large tool output on archived tasks is permanently replaced
                with a trim notice. Messages and task records stay. Runs daily; off keeps all
                output.
              </Hint>
            </label>
          }
          description="Days before trimming tool output, or off."
          below={
            save.isError && settings.data ? (
              <p className="text-meta text-muted-foreground">
                Saved value: {String(settings.data.archivedHistoryRetentionDays ?? "off")}. Your
                edit is kept above.
              </p>
            ) : null
          }
        >
          {settings.isPending ? (
            <Skeleton className="h-8 w-40" />
          ) : settings.isError ? (
            <Button variant="outline" onClick={() => void settings.refetch()}>
              Try again
            </Button>
          ) : (
            <div className="flex flex-wrap gap-2">
              <Input
                id="retention-days"
                className="w-24"
                value={draft ?? String(settings.data.archivedHistoryRetentionDays ?? "off")}
                onChange={(event) => setDraft(event.target.value)}
                disabled={save.isPending}
              />
              <Button
                variant="outline"
                disabled={draft === null || save.isPending}
                onClick={() => save.mutate()}
              >
                Save
              </Button>
            </div>
          )}
        </SettingRow>
        <SettingRow
          label="Database"
          description={
            stats.data
              ? `${megabytes(stats.data.sizeBytes)} · about ${megabytes(stats.data.reclaimableBytes)} reclaimable`
              : "Storage used by task history."
          }
        >
          {stats.isPending ? (
            <Skeleton className="h-8 w-40" />
          ) : stats.isError ? (
            <Button variant="outline" onClick={() => void stats.refetch()}>
              Try again
            </Button>
          ) : (
            <Button
              variant="outline"
              onClick={() => {
                void stats.refetch();
                setConfirm(true);
              }}
            >
              Compact database
            </Button>
          )}
        </SettingRow>
      </SettingGroup>
      {stats.data?.retentionProblem && (
        <p role="alert" className="mt-3 text-ui text-danger-foreground">
          {stats.data.retentionProblem}
        </p>
      )}
      {error && (
        <div role="alert" className="mt-3 text-ui text-danger-foreground">
          <FailureMessage failure={describeFailure(error)} />
        </div>
      )}
      <ConfirmDialog
        open={confirm}
        onOpenChange={setConfirm}
        title="Compact database?"
        confirmLabel="Compact"
        disabled={!stats.data || stats.data.busy || stats.isFetching}
        onConfirm={async () => {
          if (!stats.data) throw new Error("Reload the database estimate first.");
          try {
            const next = await api.database.compact(stats.data.revision);
            client.setQueryData(STATS_KEY, next);
            await settings.refetch();
          } catch (error) {
            await stats.refetch();
            await settings.refetch();
            throw error;
          }
        }}
      >
        <p>
          Estimated size after compaction: {megabytes(stats.data?.estimatedBytes ?? 0)}. The app
          pauses while SQLite compacts it. No history is deleted by compaction.
        </p>
        {stats.data?.busy && (
          <div className="grid gap-2">
            <p>Wait for running work to finish.</p>
            <Button
              variant="outline"
              disabled={stats.isFetching}
              onClick={() => void stats.refetch()}
            >
              Refresh estimate
            </Button>
          </div>
        )}
      </ConfirmDialog>
    </section>
  );
}
