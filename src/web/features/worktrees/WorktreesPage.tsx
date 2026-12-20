import type { Worktree } from "@shared/worktrees";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Link } from "react-router";
import { api } from "@/lib/api";
import { reloadAfterConflict } from "@/lib/data";
import { describeFailure } from "@/lib/failure";
import { Badge } from "@/ui/badge";
import { Button } from "@/ui/button";
import { ConfirmDialog } from "@/ui/confirm-dialog";
import { CopyButton } from "@/ui/copy-button";
import { toastFailure } from "@/ui/failure";
import { PageHeader } from "@/ui/layout";
import { EmptyState, ErrorState, ListSkeleton } from "@/ui/states";

const labels: Record<Worktree["state"], string> = {
  main: "Project folder",
  task: "Task",
  orphaned: "Orphaned",
  external: "External",
  missing: "Missing",
};
const action = (row: Worktree) => ({
  projectId: row.projectId,
  path: row.path,
  expectedRevision: row.revision,
  expectedHead: row.head,
  expectedBranch: row.branch,
});

export function WorktreesPage() {
  const client = useQueryClient();
  const query = useQuery({
    queryKey: ["worktrees"],
    queryFn: ({ signal }) => api.worktrees.list(signal),
  });
  const [removing, setRemoving] = useState<Worktree | null>(null);
  const [revealing, setRevealing] = useState<string | null>(null);
  async function reveal(row: Worktree) {
    if (revealing) return;
    setRevealing(row.path);
    try {
      await api.worktrees.reveal(action(row));
    } catch (error) {
      toastFailure("Could not reveal the worktree", error);
      try {
        await reloadAfterConflict(error, client, { queryKey: ["worktrees"] });
      } catch (reloadError) {
        toastFailure("Could not refresh worktrees", reloadError);
      }
    } finally {
      setRevealing(null);
    }
  }
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <PageHeader
        title="Worktrees"
        action={
          <Button
            variant="outline"
            disabled={query.isFetching}
            onClick={() => void query.refetch()}
          >
            {query.isFetching ? "Refreshing…" : "Refresh"}
          </Button>
        }
      />
      <div className="grid gap-3 overflow-auto p-4 md:p-6">
        {query.isPending ? (
          <ListSkeleton rows={4} />
        ) : query.error ? (
          <ErrorState
            title="Could not load worktrees"
            description={describeFailure(query.error).message}
            action={<Button onClick={() => void query.refetch()}>Try again</Button>}
          />
        ) : query.data.length === 0 ? (
          <EmptyState
            headline="No worktrees yet"
            description="Add a git project to see its worktrees."
          />
        ) : (
          query.data.map((row) => (
            <article
              key={row.path}
              className="grid min-w-0 gap-2 rounded-lg border border-border p-3"
            >
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-medium text-ui">{row.taskTitle ?? row.projectName}</span>
                <Badge>{labels[row.state]}</Badge>
                <span className="text-meta text-muted-foreground">
                  {row.size === null
                    ? "Size unavailable"
                    : `${(row.size / 1024 / 1024).toFixed(1)} MB`}
                </span>
              </div>
              <code className="break-all text-mono">{row.branch ?? "Detached HEAD"}</code>
              <div className="flex min-w-0 items-center gap-1 text-muted-foreground">
                <code className="break-all text-mono">{row.path}</code>
                <CopyButton text={row.path} label="Copy worktree path" />
              </div>
              {row.problem && (
                <p role="alert" className="text-meta text-danger-foreground">
                  {row.problem}
                </p>
              )}
              <div className="flex flex-wrap gap-2">
                {row.taskId && (
                  <Button variant="outline" size="sm" asChild>
                    <Link to={`/tasks/${row.taskId}`}>Open task</Link>
                  </Button>
                )}
                {row.state !== "missing" && (
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={revealing !== null}
                    onClick={() => void reveal(row)}
                  >
                    {revealing === row.path ? "Opening…" : "Reveal folder"}
                  </Button>
                )}
                {row.removable && (
                  <Button variant="ghost" size="sm" onClick={() => setRemoving(row)}>
                    Remove orphaned worktree
                  </Button>
                )}
              </div>
            </article>
          ))
        )}
      </div>
      <ConfirmDialog
        open={removing !== null}
        onOpenChange={(open) => {
          if (!open) setRemoving(null);
        }}
        title="Remove orphaned worktree?"
        confirmLabel="Remove worktree"
        onConfirm={async () => {
          if (!removing) return;
          try {
            await api.worktrees.remove(action(removing));
          } catch (error) {
            await reloadAfterConflict(error, client, { queryKey: ["worktrees"] });
            setRemoving(
              client
                .getQueryData<Worktree[]>(["worktrees"])
                ?.find((row) => row.path === removing.path) ?? null,
            );
            throw error;
          }
          await query.refetch();
        }}
      >
        <span className="break-all">{removing?.path}</span>
        <span>
          The branch is kept. Removal is refused if this folder has uncommitted or ignored files.
        </span>
      </ConfirmDialog>
    </div>
  );
}
