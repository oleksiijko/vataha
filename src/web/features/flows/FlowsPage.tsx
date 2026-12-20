import type { Flow } from "@shared/contracts";
import { Plus, Workflow } from "lucide-react";
import { useMemo } from "react";
import { Link, useSearchParams } from "react-router";
import { usePageCommands } from "@/app/page-commands";
import { BundleActions } from "@/features/sharing/BundleActions";
import { useFlowRuns, useFlows } from "@/lib/data";
import { describeFailure } from "@/lib/failure";
import { Button } from "@/ui/button";
import { PageHeader, Truncated } from "@/ui/layout";
import { EmptyState, ErrorState, ListSkeleton } from "@/ui/states";
import { NewFlowDialog } from "./NewFlowDialog";
import { RunStatus } from "./parts";
export const DESCRIBE_FLOW = `/?prompt=${encodeURIComponent("Create a flow that ")}`;

export function FlowsPage() {
  const query = useFlows();
  const [search, setSearch] = useSearchParams();
  const open = search.get("new") === "1";
  const commands = useMemo(
    () => [
      {
        id: "flow-new",
        label: "New flow",
        group: "Flows",
        icon: Plus,
        run: () => setSearch({ new: "1" }),
      },
    ],
    [setSearch],
  );
  usePageCommands(commands);
  return (
    <>
      <PageHeader
        title="Flows"
        action={
          <div className="flex gap-2">
            <BundleActions />
            {query.data?.length ? (
              <Button onClick={() => setSearch({ new: "1" })}>
                <Plus /> New flow
              </Button>
            ) : null}
          </div>
        }
      />
      {query.isLoading ? (
        <ListSkeleton className="p-6" rows={6} />
      ) : query.error ? (
        <ErrorState
          title="Flows could not be loaded"
          description={describeFailure(query.error).message}
          action={
            <Button variant="outline" onClick={() => void query.refetch()}>
              Try again
            </Button>
          }
        />
      ) : !query.data?.length ? (
        <EmptyState
          visual={<Workflow className="size-8 text-muted-foreground" />}
          headline="No flows yet"
          description="Connect steps to let agents plan, build and review work in sequence."
          actions={[
            <Button key="new" onClick={() => setSearch({ new: "1" })}>
              Add first block
            </Button>,
            <Button key="describe" asChild variant="outline">
              <Link to={DESCRIBE_FLOW}>Describe it</Link>
            </Button>,
          ]}
        />
      ) : (
        <div className="grid content-start gap-3 overflow-y-auto p-4 sm:grid-cols-2 lg:grid-cols-3 md:p-6">
          {query.data.map((flow) => (
            <FlowCard key={flow.id} flow={flow} />
          ))}
        </div>
      )}
      <NewFlowDialog open={open} onOpenChange={(next) => setSearch(next ? { new: "1" } : {})} />
    </>
  );
}
function FlowCard({ flow }: { flow: Flow }) {
  const query = useFlowRuns(flow.id, 1);
  const run = query.data?.pages[0]?.runs[0];
  return (
    <Link
      to={`/flows/${flow.id}`}
      className="group flex min-w-0 flex-col gap-5 rounded-lg border border-border p-4 transition-colors hover:border-muted-foreground/40 hover:bg-surface-2"
    >
      <div className="flex min-w-0 items-center gap-3">
        <div className="flex size-8 shrink-0 items-center justify-center rounded-md bg-surface-2">
          <Workflow className="size-4 text-muted-foreground" />
        </div>
        <Truncated className="text-title-sm">{flow.name}</Truncated>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2 text-meta text-muted-foreground">
        <span>
          {flow.graph.blocks.length} {flow.graph.blocks.length === 1 ? "block" : "blocks"}
        </span>
        {run ? (
          <RunStatus run={run} />
        ) : (
          <span>
            {query.isLoading
              ? "Loading last run…"
              : query.error
                ? "Last run unavailable"
                : "Not run yet"}
          </span>
        )}
      </div>
    </Link>
  );
}
