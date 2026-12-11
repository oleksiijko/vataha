import { Link } from "react-router";
import { useFlowRuns } from "@/lib/data";
import { describeFailure } from "@/lib/failure";
import { Button } from "@/ui/button";
import { Truncated } from "@/ui/layout";
import { EmptyState, ErrorState, ListSkeleton } from "@/ui/states";
import { RunStatus } from "./parts";
export function FlowRuns({
  flowId,
  onRun,
  disabledReason,
}: {
  flowId: string;
  onRun: () => void;
  disabledReason: string | null;
}) {
  const query = useFlowRuns(flowId);
  const runs = query.data?.pages.flatMap((page) => page.runs) ?? [];
  if (query.isLoading) return <ListSkeleton className="p-6" />;
  if (query.error)
    return (
      <ErrorState
        title="Runs could not be loaded"
        description={describeFailure(query.error).message}
        action={
          <Button variant="outline" onClick={() => void query.refetch()}>
            Try again
          </Button>
        }
      />
    );
  if (!runs.length)
    return (
      <EmptyState
        headline="Nothing has run yet"
        actions={[
          <Button
            key="run"
            disabled={disabledReason !== null}
            title={disabledReason ?? undefined}
            onClick={onRun}
          >
            Start
          </Button>,
        ]}
        description={disabledReason ?? undefined}
      />
    );
  return (
    <div className="min-h-0 overflow-y-auto p-4 md:p-6">
      <div className="mx-auto grid max-w-3xl gap-2">
        {runs.map((run) => (
          <Link
            key={run.id}
            to={`/flow-runs/${run.id}`}
            className="flex flex-wrap items-center gap-3 rounded-lg border border-border p-4 hover:bg-surface-2"
          >
            <Truncated className="min-w-0 flex-1 font-medium text-ui">{run.state.goal}</Truncated>
            <RunStatus run={run} />
            <time
              className="w-full text-meta text-muted-foreground"
              dateTime={new Date(run.createdAt).toISOString()}
            >
              {new Date(run.createdAt).toLocaleString()}
            </time>
          </Link>
        ))}
        {query.hasNextPage && (
          <Button
            variant="outline"
            disabled={query.isFetchingNextPage}
            onClick={() => void query.fetchNextPage()}
          >
            {query.isFetchingNextPage ? "Loading…" : "Load earlier runs"}
          </Button>
        )}
      </div>
    </div>
  );
}
