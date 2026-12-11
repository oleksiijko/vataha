import type { Task } from "@shared/contracts";
import { type ReactNode, useMemo, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router";
import { openNewTask } from "@/app/dialog-store";
import { BoardFloorSwitch } from "@/features/board/BoardFloorSwitch";
import { DeleteTaskDialog } from "@/features/board/task-actions";
import { TaskChatSheet } from "@/features/flow-run/TaskChatSheet";
import { useCurrentProject } from "@/lib/current-project";
import { useAdvisor, useStateQuery } from "@/lib/data";
import { describeFailure } from "@/lib/failure";
import { useKeepFocus } from "@/lib/keep-focus";
import { useNow } from "@/lib/time";
import { Button } from "@/ui/button";
import { FailureMessage } from "@/ui/failure";
import { PageHeader } from "@/ui/layout";
import { Skeleton } from "@/ui/skeleton";
import { EmptyState, ErrorState } from "@/ui/states";
import { ArrangeFloor } from "./ArrangeFloor";
import { FloorPlan } from "./FloorPlan";
import { useFloorMessages } from "./floor-messages";
import { liveLayout } from "./floor-model";
import { RunFloor } from "./RunFloor";

export function FloorPage() {
  const state = useStateQuery();
  const project = useCurrentProject();
  const advisor = useAdvisor(project?.id, 7);
  const [params] = useSearchParams();
  const flowId = params.get("flow");
  const runId = params.get("run");
  const flow = state.data?.flows.find((entry) => entry.id === flowId);
  const messages = useFloorMessages();
  const now = useNow(1_000);
  const [opened, setOpened] = useState<{ id: string; from: HTMLElement | null } | null>(null);
  const [deleting, setDeleting] = useState<{ task: Task; from: HTMLElement | null } | null>(null);
  const page = useRef<HTMLDivElement>(null);
  const restoreFocus = useKeepFocus(page);
  const returnToFloor = () => {
    if (restoreFocus()) return true;
    // The review popover is a portal, outside the list watched by useKeepFocus.
    const target =
      page.current?.querySelector<HTMLElement>("[data-floor-dot] [data-task-card]") ??
      page.current?.querySelector<HTMLElement>('[role="radio"][aria-checked="true"]');
    target?.focus({ preventScroll: true });
    target?.scrollIntoView({ block: "nearest", inline: "nearest" });
    return !!target;
  };
  const layout = useMemo(
    () =>
      liveLayout(
        state.data?.tasks ?? [],
        state.data?.agents ?? [],
        state.data?.rooms ?? [],
        project?.id ?? "",
      ),
    [state.data?.tasks, state.data?.agents, state.data?.rooms, project?.id],
  );
  const openTask = (task: Task, from: HTMLElement | null) => setOpened({ id: task.id, from });
  const deleteTask = (task: Task, from: HTMLElement | null) => setDeleting({ task, from });
  const header = (
    <PageHeader
      className="px-3 sm:px-6"
      title={<BoardFloorSwitch view="floor" />}
      action={
        layout.rooms.length > 0 && (
          <Button onClick={() => openNewTask(project?.id)}>New task</Button>
        )
      }
    />
  );
  let content: ReactNode;
  if (state.isPending) {
    content = (
      <>
        {header}
        <FloorSkeleton />
      </>
    );
  } else if (state.error) {
    const failure = describeFailure(state.error);
    content = (
      <>
        {header}
        <ErrorState
          title="Could not load the Floor"
          description={failure.message}
          details={failure.details ?? undefined}
          action={
            <Button variant="outline" onClick={() => void state.refetch()}>
              Try again
            </Button>
          }
        />
      </>
    );
  } else if (runId && state.data) {
    content = (
      <RunFloor
        runId={runId}
        state={state.data}
        messages={messages}
        now={now}
        onOpen={openTask}
        onDelete={deleteTask}
        tips={advisor.data?.tips ?? []}
      />
    );
  } else if (flowId && flow && state.data) {
    content = (
      <ArrangeFloor
        key={flow.id}
        flow={flow}
        agents={state.data.agents}
        project={project}
        tips={advisor.data?.tips ?? []}
        onOpen={openTask}
        onDelete={deleteTask}
      />
    );
  } else if (flowId) {
    content = (
      <>
        <PageHeader title="Floor" />
        <EmptyState
          headline="Flow not found"
          actions={[
            <Button key="flows" asChild>
              <Link to="/flows">Go to Flows</Link>
            </Button>,
          ]}
        />
      </>
    );
  } else {
    content = (
      <>
        {header}
        {layout.rooms.length === 0 &&
        layout.review.length === 0 &&
        layout.attention.length === 0 ? (
          <EmptyState
            headline="Nobody is working"
            actions={[
              <Button key="new" onClick={() => openNewTask(project?.id)}>
                New task
              </Button>,
            ]}
          />
        ) : (
          <FloorPlan
            layout={layout}
            project={project}
            tips={advisor.data?.tips ?? []}
            messages={messages}
            now={now}
            onOpen={openTask}
            onDelete={deleteTask}
          />
        )}
      </>
    );
  }

  return (
    <div ref={page} className="flex min-h-0 flex-1 flex-col" data-testid="floor-page">
      {content}
      {advisor.error && !state.isPending && !state.error && (
        <div
          role="alert"
          className="flex shrink-0 flex-wrap items-center gap-2 border-t border-border px-4 py-2 text-meta"
        >
          <span>Could not load tips.</span>
          <FailureMessage failure={describeFailure(advisor.error)} />
          <Button size="sm" variant="outline" onClick={() => void advisor.refetch()}>
            Try again
          </Button>
        </div>
      )}
      <TaskChatSheet
        taskId={opened?.id ?? null}
        opener={opened?.from ?? null}
        onFocusLost={returnToFloor}
        onClose={() => {
          setOpened(null);
          restoreFocus();
        }}
      />
      <DeleteTaskDialog
        task={deleting?.task ?? null}
        returnFocusTo={deleting?.from}
        onFocusLost={restoreFocus}
        onClose={() => setDeleting(null)}
      />
    </div>
  );
}

function FloorSkeleton() {
  return (
    <div
      role="status"
      aria-label="Loading the Floor"
      className="flex flex-1 flex-wrap content-start gap-8 overflow-hidden bg-background p-8"
    >
      {[0, 1, 2].map((room) => (
        <div key={room} className="h-52 w-72 rounded-xl border border-border bg-surface p-6">
          <Skeleton className="mb-8 h-4 w-24" />
          <div className="flex gap-6">
            <Skeleton className="h-10 w-14 rounded-lg" />
            <Skeleton className="h-10 w-14 rounded-lg" />
          </div>
        </div>
      ))}
    </div>
  );
}
