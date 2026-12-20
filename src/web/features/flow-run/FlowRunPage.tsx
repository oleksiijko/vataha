// Adapted from agetor (MIT). See THIRD_PARTY_NOTICES.md.
import type { Changes, FlowRun, FlowRunView, PickFlow, Task } from "@shared/contracts";
import { outgoing, reworkTarget } from "@shared/flow-graph";
import { decisionResult } from "@shared/flow-outputs";
import { SUMMARY_MAX } from "@shared/limits";
import { useInfiniteQuery, useQueryClient } from "@tanstack/react-query";
import { ReactFlowProvider, useEdgesState, useNodesState } from "@xyflow/react";
import { ArrowLeft, PanelRight } from "lucide-react";
import { type MouseEvent, useEffect, useMemo, useRef, useState } from "react";
import { Link, useParams, useSearchParams } from "react-router";
import { ChangesTab } from "@/features/task/Inspector";
import { api } from "@/lib/api";
import {
  applyLocally,
  reloadAfterConflict,
  useAgents,
  useAllTasks,
  useFlow,
  useFlowRun,
} from "@/lib/data";
import { describeFailure } from "@/lib/failure";
import { useGuardedAction } from "@/lib/guarded-action";
import { useKeepFocus } from "@/lib/keep-focus";
import { useMediaQuery } from "@/lib/media";
import { Button } from "@/ui/button";
import { FailureMessage } from "@/ui/failure";
import { Field } from "@/ui/field";
import { IconButton } from "@/ui/icon-button";
import { Truncated } from "@/ui/layout";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "@/ui/sheet";
import { ErrorState, ListSkeleton } from "@/ui/states";
import { Textarea } from "@/ui/textarea";
import { FlowCanvas } from "../flows/canvas/FlowCanvas";
import {
  type BlockEdge,
  type BlockNode,
  graphSignature,
  mergeEdges,
  mergeNodes,
  toEdges,
  toNodes,
} from "../flows/canvas/model";
import { CanvasFloorSwitch, RunStatus } from "../flows/parts";
import { WhatIfButton } from "../flows/RunFlowDialog";
import { liveState, stateAt } from "../flows/replay";
import { DecisionComparison } from "./DecisionComparison";
import { ReplayControls } from "./ReplayControls";
import { ResultFields, RunPanel } from "./RunPanel";
import { TaskChatSheet } from "./TaskChatSheet";

export function FlowRunPage() {
  const { runId } = useParams();
  const [search] = useSearchParams();
  const query = useFlowRun(runId);
  if (query.isLoading) return <ListSkeleton className="p-6" />;
  if (!query.data || query.error)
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
  const { run } = query.data;
  const answer = decisionResult(run);
  if (!query.isPlaceholderData && run.state.whatIf && answer && search.get("view") !== "run") {
    return <DecisionComparison run={run} baseline={run.state.whatIf} answer={answer} />;
  }
  return (
    <ReactFlowProvider key={query.data.run.id}>
      <RunView view={query.data} stale={query.isPlaceholderData} />
    </ReactFlowProvider>
  );
}
function RunView({ view, stale }: { view: FlowRunView; stale: boolean }) {
  const { run, events } = view;
  const container = useRef<HTMLDivElement>(null);
  useKeepFocus(container);
  const flow = useFlow(run.flowId ?? undefined).data;
  const agents = useAgents().data ?? [];
  const tasks = useAllTasks().data ?? [];
  const [nodes, setNodes, onNodesChange] = useNodesState<BlockNode>(toNodes(run.snapshot));
  const [edges, setEdges, onEdgesChange] = useEdgesState<BlockEdge>(toEdges(run.snapshot));
  const signature = graphSignature(run.snapshot);
  const snapshot = useRef(run.snapshot);
  snapshot.current = run.snapshot;
  // Content, never an HTTP object's identity, triggers a graph merge.
  // biome-ignore lint/correctness/useExhaustiveDependencies: signature is the primitive identity of snapshot.current
  useEffect(() => {
    setNodes((current) => mergeNodes(current, snapshot.current));
    setEdges((current) => mergeEdges(current, snapshot.current));
  }, [signature, setNodes, setEdges]);
  const finished = run.status === "completed" || run.status === "stopped";
  const replay = useInfiniteQuery({
    queryKey: ["flow-replay", run.id, run.revision],
    enabled: finished,
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam, signal }) => api.flowRuns.replay(run.id, pageParam, signal),
    getNextPageParam: (page) => page.before ?? undefined,
  });
  useEffect(() => {
    if (finished && replay.hasNextPage && !replay.isFetching && !replay.error)
      void replay.fetchNextPage();
  }, [finished, replay.hasNextPage, replay.isFetching, replay.error, replay.fetchNextPage]);
  const entries = useMemo(
    () => replay.data?.pages.toReversed().flatMap((page) => page.entries) ?? [],
    [replay.data],
  );
  const replayReady = finished && replay.isSuccess && !replay.hasNextPage;
  const [moment, setMoment] = useState<number | null>(null);
  const at = replayReady ? Math.min(moment ?? run.updatedAt, run.updatedAt) : null;
  const state =
    at === null ? liveState(run, events, tasks) : stateAt(run.snapshot, entries, at, tasks);
  const [selected, select] = useState<string | null>(null);
  const [panelOpen, setPanelOpen] = useState(false);
  const [panelTab, setPanelTab] = useState("timeline");
  const wide = useMediaQuery("(min-width: 1024px)");
  const selectedTasks = selected ? (state.tasks[selected] ?? []) : [];
  const panel = (
    <RunPanel
      run={run}
      events={events}
      at={at}
      onBlock={select}
      tab={panelTab}
      onTab={(value) => {
        setPanelTab(value);
        setPanelOpen(true);
      }}
    />
  );
  const actions = useRunActions(run);
  const race =
    run.status === "waiting" && run.state.waiting?.kind === "pick"
      ? run.state.active.find((active) => active.race)
      : undefined;
  return (
    <div ref={container} className="flex min-h-0 flex-1 flex-col" aria-busy={stale}>
      <header className="flex shrink-0 flex-wrap items-center gap-2 border-b border-border p-3 md:px-4">
        <IconButton label={run.flowId ? "Back to flow" : "Back to flows"} asChild>
          <Link to={run.flowId ? `/flows/${run.flowId}?tab=runs` : "/flows"}>
            <ArrowLeft />
          </Link>
        </IconButton>
        <h1
          tabIndex={-1}
          className="min-w-0 flex-1 rounded-sm text-title-sm focus-visible:outline-2 focus-visible:outline-ring focus-visible:outline-offset-2"
        >
          <Truncated>{flow?.name ?? "Flow run"}</Truncated>
        </h1>
        {!stale && flow && <WhatIfButton flow={flow} run={run} />}
        {!stale && run.state.whatIf && decisionResult(run) && (
          <Button asChild size="sm" variant="outline">
            <Link to={`/flow-runs/${run.id}`}>Compare</Link>
          </Button>
        )}
        <CanvasFloorSwitch flowId={run.flowId} runId={run.id} />
        <div className="flex w-full items-center justify-end gap-2 md:w-auto">
          {at !== null && at < run.updatedAt && (
            <span className="text-meta text-muted-foreground">Final result</span>
          )}
          <RunStatus run={run} attention={Object.values(state.attention)[0]} />
          {!wide && (
            <IconButton label="Timeline and room" onClick={() => setPanelOpen(true)}>
              <PanelRight />
            </IconButton>
          )}
        </div>
      </header>
      <div className="flex min-h-0 flex-1">
        <div className="relative flex min-w-0 flex-1 flex-col">
          {race && (
            <section
              aria-label="Race contenders"
              className="grid max-h-[45%] shrink-0 gap-3 overflow-y-auto border-b border-border p-4 md:grid-flow-col md:auto-cols-fr"
            >
              {race.race?.contenders.map((id, index) => {
                const task = tasks.find((task) => task.id === id);
                const result = race.results?.find((result) => result.taskId === id);
                const eligible = run.state.waiting?.options?.includes(id);
                return (
                  <article
                    key={id}
                    className="grid min-w-0 content-start gap-3 rounded-lg border border-border p-3"
                  >
                    <h2 className="font-medium text-ui">
                      {task
                        ? (agents.find((agent) => agent.id === task.agentId)?.name ?? task.title)
                        : `Contender ${index + 1}`}
                    </h2>
                    <p className="text-ui whitespace-pre-wrap break-words">
                      {result?.result.summary ??
                        (race.failed?.includes(id)
                          ? "This contender failed."
                          : "Waiting for a result…")}
                    </p>
                    <h3 className="text-label text-muted-foreground">Changes</h3>
                    {task ? (
                      <ContenderChanges
                        task={task}
                        actions={actions}
                        disabled={stale || !eligible}
                      />
                    ) : (
                      <p className="text-meta text-muted-foreground">
                        The task is no longer available.
                      </p>
                    )}
                  </article>
                );
              })}
            </section>
          )}
          <FlowCanvas
            graph={run.snapshot}
            agents={agents}
            nodes={nodes}
            edges={edges}
            onNodesChange={onNodesChange}
            onEdgesChange={onEdgesChange}
            onSelect={select}
            state={state}
            readOnly
          />
          <div className="z-10 flex shrink-0 flex-col items-center gap-2 border-t border-border bg-surface p-3">
            {finished ? (
              replayReady && at !== null ? (
                <div className="w-full max-w-lg">
                  <ReplayControls
                    start={run.createdAt}
                    end={run.updatedAt}
                    at={at}
                    onTime={setMoment}
                  />
                </div>
              ) : replay.error ? (
                <div role="alert">
                  <FailureMessage failure={describeFailure(replay.error)} />
                  <Button variant="outline" onClick={() => void replay.refetch()}>
                    Load replay again
                  </Button>
                </div>
              ) : (
                <span role="status" className="text-meta text-muted-foreground">
                  Loading replay…
                </span>
              )
            ) : (
              <RunControls key={run.revision} run={run} actions={actions} disabled={stale} />
            )}
            {actions.failure !== null && (
              <div role="alert" className="w-full max-w-lg text-danger-foreground">
                <FailureMessage failure={describeFailure(actions.failure)} />
              </div>
            )}
          </div>
        </div>
        {wide && (
          <aside
            aria-label="Run details"
            className="flex w-80 shrink-0 flex-col border-l border-border"
          >
            {panel}
          </aside>
        )}
      </div>
      {!wide && (
        <Sheet open={panelOpen && selected === null} onOpenChange={setPanelOpen}>
          <SheetContent className="gap-0 p-0 pt-12">
            <SheetTitle className="sr-only">Run details</SheetTitle>
            <SheetDescription className="sr-only">Timeline and room.</SheetDescription>
            {panel}
          </SheetContent>
        </Sheet>
      )}
      <TaskChatSheet
        blockId={selected}
        taskIds={selectedTasks}
        graph={run.snapshot}
        at={at}
        onClose={() => select(null)}
      />
    </div>
  );
}
function useRunActions(run: FlowRun) {
  const client = useQueryClient();
  const guard = useGuardedAction();
  const [activeAction, setActiveAction] = useState<string | null>(null);
  const busy = guard.busy ? activeAction : null;
  const [readyRevision, setReadyRevision] = useState<number | null>(null);
  const ready = readyRevision === run.revision;
  useEffect(() => {
    const timer = setTimeout(() => setReadyRevision(run.revision), 600);
    return () => clearTimeout(timer);
  }, [run.revision]);
  const [failure, setFailure] = useState<unknown>(null);
  async function perform(
    action: "pause" | "resume" | "approve" | "request-changes" | "retry" | "skip" | "stop" | "pick",
    event: MouseEvent<HTMLButtonElement>,
    choice?: Omit<PickFlow, "expectedRevision">,
    note?: string,
  ) {
    // A second click belongs to the previous gesture even if its request has finished.
    if (guard.isRunning() || (action !== "stop" && (!ready || event.detail > 1))) return;
    // Pointer clicks do not focus buttons in every browser. KeepFocus needs a real origin.
    event.currentTarget.focus({ preventScroll: true });
    await guard.run(
      async () => {
        setActiveAction(action);
        setFailure(null);
        let next: FlowRun;
        switch (action) {
          case "pick":
            if (!choice) throw new Error("Choose a contender or a way on first.");
            next = await api.flowRuns.pick(run.id, { ...choice, expectedRevision: run.revision });
            break;
          case "pause":
          case "resume":
            next = await api.flowRuns.pause(run.id, {
              paused: action === "pause",
              expectedRevision: run.revision,
            });
            break;
          case "request-changes":
            next = await api.flowRuns.requestChanges(run.id, {
              note: note ?? "",
              expectedRevision: run.revision,
            });
            break;
          case "approve":
            next = await api.flowRuns.approve(run.id, { note, expectedRevision: run.revision });
            break;
          case "retry":
            next = await api.flowRuns.retry(run.id, run.revision);
            break;
          case "skip":
            next = await api.flowRuns.skip(run.id, run.revision);
            break;
          case "stop":
            next = await api.flowRuns.stop(run.id, run.revision);
            break;
        }
        applyLocally({ t: "flow_run.updated", run: next });
        await client.invalidateQueries({ queryKey: ["flow-run", run.id] });
      },
      async (error) => {
        setFailure(error);
        await reloadAfterConflict(error, client, {
          predicate: (query) => query.queryKey[0] === "flow-run" || query.queryKey[2] === "changes",
        });
      },
    );
  }
  return { busy, failure, perform, ready };
}
function RunControls({
  run,
  actions,
  disabled,
}: {
  run: FlowRun;
  actions: ReturnType<typeof useRunActions>;
  disabled: boolean;
}) {
  const [note, setNote] = useState("");
  const target = reworkTarget(run);
  const active = run.state.active[0];
  const paused = run.status === "waiting" && run.state.waiting?.kind === "pause";
  const pauseLabel = run.state.pauseAfterBlock ? "Cancel pause" : "Pause after step";
  const canPause =
    run.status === "running" && active && outgoing(run.snapshot, active.blockId).length > 0;
  const latest = run.state.handoffs.at(-1);
  const waiting = run.state.waiting;
  const gate = run.status === "waiting" && (waiting?.kind ?? "gate") === "gate";
  const busy = actions.busy !== null || disabled || !actions.ready;
  return (
    <div className="grid w-full max-w-lg gap-3">
      <section
        aria-label="Decision details"
        // biome-ignore lint/a11y/noNoninteractiveTabindex: the bounded prompt must scroll from the keyboard
        tabIndex={0}
        className="grid max-h-[min(46dvh,25rem)] gap-3 overflow-y-auto overscroll-contain rounded-sm focus-visible:outline-2 focus-visible:outline-ring focus-visible:outline-offset-2"
      >
        {(run.state.blocked?.reason ?? waiting?.reason) && (
          <p className="text-ui whitespace-pre-wrap break-words">
            {run.state.blocked?.reason ?? waiting?.reason}
          </p>
        )}
        {run.state.blocked?.objections?.map((text, i) => (
          <p
            // biome-ignore lint/suspicious/noArrayIndexKey: the contract has positional entries without ids
            key={`${i}-${text}`}
            className="rounded-md bg-warning-tint p-2 text-ui text-warning-foreground whitespace-pre-wrap break-words"
          >
            {text}
          </p>
        ))}
        {target && latest && (
          <details className="text-ui">
            <summary className="cursor-pointer break-words">Review {target.name}</summary>
            <p className="mt-1 whitespace-pre-wrap break-words text-muted-foreground">
              {latest.summary}
            </p>
            <ResultFields data={latest.data} />
          </details>
        )}
        {gate && (
          <details className="text-meta text-muted-foreground" open={Boolean(target)}>
            <summary className="cursor-pointer">Review instructions</summary>
            <Field id="approval-note" label="Instructions for the next step" className="mt-1">
              <Textarea
                id="approval-note"
                maxLength={SUMMARY_MAX}
                placeholder={target ? "What should change?" : "Optional instructions"}
                value={note}
                rows={2}
                onChange={(event) => setNote(event.target.value)}
              />
            </Field>
          </details>
        )}
      </section>
      <div className="flex shrink-0 flex-wrap items-center justify-center gap-2">
        {gate && (
          <Button
            data-focus-row="approve"
            aria-disabled={busy}
            onClick={(event) => {
              if (!busy) void actions.perform("approve", event, undefined, note);
            }}
          >
            {actions.busy === "approve" ? "Approving…" : "Approve"}
          </Button>
        )}
        {target && (
          <Button
            variant="outline"
            data-focus-row="request-changes"
            disabledReason={!note.trim() ? "Add a note describing what to change" : undefined}
            aria-disabled={busy || !note.trim()}
            onClick={(event) => {
              if (!busy && note.trim())
                void actions.perform("request-changes", event, undefined, note);
            }}
          >
            {actions.busy === "request-changes" ? "Sending back…" : "Request changes"}
          </Button>
        )}
        {run.status === "blocked" && (
          <>
            <Button
              data-focus-row="retry"
              aria-disabled={busy}
              onClick={(event) => {
                if (!busy) void actions.perform("retry", event);
              }}
            >
              {actions.busy === "retry" ? "Retrying…" : "Retry"}
            </Button>
            <Button
              disabled={run.state.blocked?.kind === "budget"}
              data-focus-row="skip"
              variant="outline"
              aria-disabled={busy}
              onClick={(event) => {
                if (!busy) void actions.perform("skip", event);
              }}
            >
              Skip
            </Button>
          </>
        )}
        {run.status === "waiting" &&
          waiting?.kind === "branch" &&
          waiting.options?.map((branch) => (
            <Button
              key={branch}
              variant="outline"
              data-focus-row={`pick-${branch}`}
              aria-disabled={busy}
              onClick={(event) => {
                if (!busy) void actions.perform("pick", event, { branch });
              }}
            >
              {branch}
            </Button>
          ))}
        {(paused || canPause) && (
          <Button
            variant={paused ? "default" : "outline"}
            data-focus-row="pause"
            aria-disabled={busy}
            onClick={(event) => {
              if (!busy)
                void actions.perform(
                  paused || run.state.pauseAfterBlock ? "resume" : "pause",
                  event,
                );
            }}
          >
            {paused ? "Resume" : pauseLabel}
          </Button>
        )}
        <Button
          variant={run.status === "running" ? "default" : "outline"}
          data-focus-row="stop"
          aria-disabled={actions.busy !== null || disabled}
          onClick={(event) => {
            if (!disabled) void actions.perform("stop", event);
          }}
        >
          {actions.busy === "stop" ? "Stopping…" : "Stop"}
        </Button>
      </div>
    </div>
  );
}

function ContenderChanges({
  task,
  actions,
  disabled,
}: {
  task: Task;
  actions: ReturnType<typeof useRunActions>;
  disabled: boolean;
}) {
  const [review, setReview] = useState<Changes | null>(null);
  return (
    <>
      <ChangesTab task={task} onReviewChange={setReview} />
      <Button
        variant="outline"
        data-focus-row={`pick-${task.id}`}
        aria-disabled={
          actions.busy !== null || disabled || !actions.ready || !review?.headSha || !review.baseSha
        }
        onClick={(event) => {
          if (!disabled && review?.headSha && review.baseSha)
            void actions.perform("pick", event, {
              taskId: task.id,
              headSha: review.headSha,
              baseSha: review.baseSha,
            });
        }}
      >
        Pick this one
      </Button>
    </>
  );
}
