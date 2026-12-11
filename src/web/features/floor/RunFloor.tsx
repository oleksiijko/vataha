import type { RoomMessage, State, Task, Tip } from "@shared/contracts";
import { useMemo } from "react";
import { Link } from "react-router";
import { CanvasFloorSwitch, RunStatus } from "@/features/flows/parts";
import { liveState } from "@/features/flows/replay";
import { useFlowRun } from "@/lib/data";
import { describeFailure } from "@/lib/failure";
import { Button } from "@/ui/button";
import { Truncated } from "@/ui/layout";
import { ErrorState, ListSkeleton } from "@/ui/states";
import { statusLabel } from "@/ui/status";
import { FloorPlan } from "./FloorPlan";
import { arrangeLayout } from "./floor-model";

export function RunFloor({
  runId,
  tips,
  state,
  messages,
  now,
  onOpen,
  onDelete,
}: {
  runId: string;
  state: State;
  tips: Tip[];
  messages: RoomMessage[];
  now: number;
  onOpen: (task: Task, from: HTMLElement | null) => void;
  onDelete: (task: Task, from: HTMLElement | null) => void;
}) {
  const query = useFlowRun(runId);
  const run = query.data?.run;
  const layout = useMemo(
    () =>
      run
        ? arrangeLayout(
            run.snapshot,
            state.agents,
            state.tasks.filter((task) => task.parentTaskId === run.taskId),
          )
        : null,
    [run, state.agents, state.tasks],
  );
  if (query.isPending) return <ListSkeleton className="p-6" />;
  if (query.error || !run || !layout)
    return (
      <ErrorState
        title="The run could not be loaded"
        description={describeFailure(query.error).message}
        action={
          <Button variant="outline" onClick={() => void query.refetch()}>
            Try again
          </Button>
        }
      />
    );
  const parent = state.tasks.find((task) => task.id === run.taskId);
  const project = state.projects.find((project) => project.id === parent?.projectId) ?? null;
  const live = liveState(run, query.data.events, state.tasks);
  const labels = {
    pending: "To do",
    active: "Working",
    done: "Done",
    blocked: "Needs you",
    failed: "Failed",
    skipped: "Skipped",
    stopped: "Stopped",
  };
  return (
    <>
      <header className="flex shrink-0 flex-wrap items-center gap-2 border-b border-border p-3 sm:px-6">
        <h1 className="min-w-0 flex-1 text-title-sm">
          <Truncated>{parent?.title ?? "Flow run"}</Truncated>
        </h1>
        <CanvasFloorSwitch flowId={run.flowId} runId={run.id} view="floor" />
        <RunStatus run={run} attention={Object.values(live.attention)[0]} />
        <Button asChild variant="outline">
          <Link to={`/flow-runs/${run.id}`}>Open run</Link>
        </Button>
      </header>
      <FloorPlan
        layout={layout}
        graph={run.snapshot}
        project={project}
        tips={tips}
        messages={messages}
        now={now}
        onOpen={onOpen}
        onDelete={onDelete}
        roomStatus={(room) => {
          const attention =
            live.attention[room.id] ??
            (run.state.waiting?.blockId === room.id || run.state.blocked?.blockId === room.id
              ? parent?.attention
              : null);
          return (
            <Truncated>
              {attention
                ? statusLabel("needs_you", attention)
                : labels[live.blocks[room.id] ?? "pending"]}
            </Truncated>
          );
        }}
      />
    </>
  );
}
