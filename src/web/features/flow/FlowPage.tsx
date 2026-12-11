// Adapted from agetor (MIT). See THIRD_PARTY_NOTICES.md.
import {
  type Block,
  type Flow,
  type FlowGraph,
  flowGraphInputSchema,
  flowProblemsSchema,
} from "@shared/contracts";
import { blockAgentIds, graphProblems, PORTS } from "@shared/flow-graph";
import { newId } from "@shared/ids";
import { NAME_MAX } from "@shared/limits";
import {
  type ReactFlowInstance,
  ReactFlowProvider,
  useEdgesState,
  useNodesState,
} from "@xyflow/react";
import { ArrowLeft, Check, LayoutGrid, PanelRight, Play, Redo2, Save, Undo2 } from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Link, useBeforeUnload, useBlocker, useParams, useSearchParams } from "react-router";
import { insideLayer, isTyping } from "@/app/shortcuts";
import { ApiError, api } from "@/lib/api";
import {
  applyLocally,
  queryClient,
  reloadAfterConflict,
  STATE_KEY,
  useAgents,
  useEngines,
  useFlow,
} from "@/lib/data";
import { describeFailure } from "@/lib/failure";
import { useGuardedAction } from "@/lib/guarded-action";
import { useMediaQuery } from "@/lib/media";
import { Button } from "@/ui/button";
import { ConfirmDialog } from "@/ui/confirm-dialog";
import { FailureMessage, toastFailure } from "@/ui/failure";
import { IconButton } from "@/ui/icon-button";
import { Input } from "@/ui/input";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "@/ui/sheet";
import { EmptyState, ErrorState, ListSkeleton } from "@/ui/states";
import { BlockPalette, BlockSettings } from "../flows/BlockSettings";
import { FIT_OPTIONS, FlowCanvas } from "../flows/canvas/FlowCanvas";
import {
  type GraphHistory,
  HISTORY_SETTLE_MS,
  historyShortcut,
  recordGraph,
  travelHistory,
} from "../flows/canvas/history";
import {
  autoLayout,
  type BlockEdge,
  type BlockNode,
  blockSummary,
  fromCanvas,
  mergeEdges,
  mergeNodes,
  missingAgents,
  newBlock,
  toEdges,
  toNodes,
} from "../flows/canvas/model";
import { FlowRuns } from "../flows/FlowRuns";
import { DESCRIBE_FLOW } from "../flows/FlowsPage";
import { CanvasFloorSwitch } from "../flows/parts";
import { RunFlowDialog } from "../flows/RunFlowDialog";

export function FlowPage() {
  const { flowId } = useParams();
  const query = useFlow(flowId);
  if (query.isLoading) return <ListSkeleton className="p-6" />;
  if (query.error)
    return (
      <ErrorState
        title="The flow could not be loaded"
        description={describeFailure(query.error).message}
        action={
          <Button variant="outline" onClick={() => void query.refetch()}>
            Try again
          </Button>
        }
      />
    );
  if (!query.data)
    return (
      <EmptyState
        headline="Flow not found"
        actions={[
          <Button key="back" asChild>
            <Link to="/flows">Back to flows</Link>
          </Button>,
        ]}
      />
    );
  return (
    <ReactFlowProvider key={query.data.id}>
      <FlowEditor flow={query.data} />
    </ReactFlowProvider>
  );
}
function FlowEditor({ flow }: { flow: Flow }) {
  const agents = useAgents().data ?? [];
  const engines = useEngines().data ?? [];
  const [nodes, setNodes, onNodesChange] = useNodesState<BlockNode>(toNodes(flow.graph));
  const [edges, setEdges, onEdgesChange] = useEdgesState<BlockEdge>(toEdges(flow.graph));
  const [name, setName] = useState(flow.name);
  const [startBlockId, setStartBlockId] = useState(flow.graph.startBlockId);
  const [maxSteps, setMaxSteps] = useState(flow.graph.maxSteps);
  const [saved, setSaved] = useState(flow);
  const [selection, select] = useState<string | null>(null);
  const [panelOpen, setPanelOpen] = useState(false);
  const [runOpen, setRunOpen] = useState(false);
  const saveGuard = useGuardedAction();
  const saving = saveGuard.busy;
  const [failure, setFailure] = useState<unknown>(null);
  const [serverProblems, setServerProblems] = useState<string[]>([]);
  const [reloadOpen, setReloadOpen] = useState(false);
  const [invalidInputs, setInvalidInputs] = useState(false);
  const [draftRevision, setDraftRevision] = useState(0);
  const panelFields = useRef<HTMLFieldSetElement>(null);
  const [search, setSearch] = useSearchParams();
  const tab = search.get("tab") === "runs" ? "runs" : "edit";
  const wide = useMediaQuery("(min-width: 1024px)");
  const canvas = useRef<ReactFlowInstance<BlockNode, BlockEdge> | null>(null);
  const graph = useMemo(
    () => fromCanvas(nodes, edges, startBlockId, maxSteps),
    [nodes, edges, startBlockId, maxSteps],
  );
  const serialized = JSON.stringify({ name, graph });
  const dragging = nodes.some((node) => node.dragging);
  let editLockReason: string | undefined;
  if (saving) editLockReason = "Saving…";
  else if (dragging) editLockReason = "Finish moving the block first";
  // Native validity must follow fields removed by a graph edit or remounted by a resize.
  // biome-ignore lint/correctness/useExhaustiveDependencies: these values identify the rendered form
  useLayoutEffect(() => {
    setInvalidInputs(Boolean(panelFields.current?.querySelector(":invalid")));
  }, [serialized, selection, wide, panelOpen, tab, draftRevision]);
  const dirty =
    invalidInputs || serialized !== JSON.stringify({ name: saved.name, graph: saved.graph });
  const conflict = flow.revision > saved.revision;
  let saveReason: string | undefined;
  if (invalidInputs) saveReason = "Correct the highlighted field first";
  else if (conflict) saveReason = "Reload the changed flow first";
  else if (!dirty) saveReason = "All changes saved";
  else if (!name.trim()) saveReason = "Name the flow first";
  const [history, setHistory] = useState<GraphHistory>({
    past: [],
    current: serialized,
    future: [],
  });
  const parsed = flowGraphInputSchema.safeParse(graph);
  const problems = [...graphProblems(graph), ...missingAgents(graph, agents), ...serverProblems];
  if (!parsed.success) problems.push(...parsed.error.issues.map((issue) => issue.message));
  const absentEngine = graph.blocks
    .flatMap(blockAgentIds)
    .map((id) => agents.find((agent) => agent.id === id))
    .find(
      (agent) =>
        agent &&
        engines.find((engine) => engine.id === agent.engineId)?.status?.installed === false,
    );
  const runReason = invalidInputs
    ? "Correct the highlighted field first"
    : graph.blocks.length === 0
      ? "Add a block first"
      : (problems[0] ??
        (absentEngine
          ? `Set up ${absentEngine.name}'s engine`
          : conflict
            ? "Reload the changed flow first"
            : dirty
              ? "Save changes first"
              : null));
  const blocker = useBlocker(
    ({ currentLocation, nextLocation }) =>
      dirty && currentLocation.pathname !== nextLocation.pathname,
  );
  useBeforeUnload((event) => {
    if (dirty) {
      event.preventDefault();
      event.returnValue = "";
    }
  });
  useEffect(() => {
    if (dragging) return;
    const timer = setTimeout(
      () => setHistory((current) => recordGraph(current, serialized)),
      HISTORY_SETTLE_MS,
    );
    return () => clearTimeout(timer);
  }, [serialized, dragging]);

  function restore(next: { name: string; graph: FlowGraph }) {
    setInvalidInputs(false);
    setDraftRevision((current) => current + 1);
    setName(next.name);
    setNodes((current) => mergeNodes(current, next.graph));
    setEdges((current) => mergeEdges(current, next.graph));
    setStartBlockId(next.graph.startBlockId);
    setMaxSteps(next.graph.maxSteps);
    setServerProblems([]);
    setFailure(null);
    select((id) => (next.graph.blocks.some((block) => block.id === id) ? id : null));
  }
  function travel(direction: "undo" | "redo") {
    if (saveGuard.isRunning() || dragging) return;
    const next = travelHistory(recordGraph(history, serialized), direction);
    setHistory(next);
    // History only contains states serialized by this editor, never external input.
    restore(JSON.parse(next.current) as { name: string; graph: FlowGraph });
  }
  function removeSelected() {
    if (saveGuard.isRunning()) return;
    setHistory((current) => recordGraph(current, serialized));
    setInvalidInputs(false);
    const removed = new Set(
      nodes.filter((node) => node.selected || node.id === selection).map((node) => node.id),
    );
    const kept = nodes.filter((node) => !removed.has(node.id));
    setNodes(kept);
    setEdges((current) =>
      current.filter(
        (edge) => !edge.selected && !removed.has(edge.source) && !removed.has(edge.target),
      ),
    );
    if (removed.has(startBlockId)) setStartBlockId(kept[0]?.id ?? "");
    select(null);
    setServerProblems([]);
  }
  const keyboard = useRef({ travel, removeSelected, selectBlock });
  keyboard.current = { travel, removeSelected, selectBlock };
  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (
        event.defaultPrevented ||
        isTyping(event.target) ||
        insideLayer(event.target) ||
        document.querySelector(
          '[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"], [data-slot="popover-content"]',
        )
      )
        return;
      const direction = historyShortcut(event);
      if (direction) {
        event.preventDefault();
        keyboard.current.travel(direction);
      } else if (event.key === "Delete" || event.key === "Backspace") {
        event.preventDefault();
        keyboard.current.removeSelected();
      } else if (event.key === "Escape") keyboard.current.selectBlock(null);
    }
    if (!saving && tab === "edit") document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [saving, tab]);

  function fit() {
    if (canvas.current)
      void canvas.current
        .fitView(FIT_OPTIONS)
        .catch((error: unknown) => toastFailure("Could not fit the canvas", error));
  }
  function add(type: Block["type"]) {
    if (saveGuard.isRunning()) return;
    if (!validPanel()) return;
    setHistory((current) => recordGraph(current, serialized));
    const block = newBlock(type, newId(), graph, agents[0]?.id ?? "unassigned");
    setNodes((current) => [...current, ...toNodes({ ...graph, blocks: [block] })]);
    if (!startBlockId) setStartBlockId(block.id);
    select(block.id);
    setPanelOpen(true);
    setServerProblems([]);
    requestAnimationFrame(fit);
  }
  function save() {
    if (dragging || conflict || !validPanel()) return;
    return saveGuard.run(
      async () => {
        setFailure(null);
        setServerProblems([]);
        const next = await api.flows.update(flow.id, {
          name,
          graph,
          expectedRevision: saved.revision,
        });
        setSaved(next);
        restore({ name: next.name, graph: next.graph });
        applyLocally({ t: "flow.updated", flow: next });
      },
      async (error) => {
        setFailure(error);
        const parsed = flowProblemsSchema.safeParse(error instanceof ApiError ? error.body : null);
        if (parsed.success) setServerProblems(parsed.data.problems);
        await reloadAfterConflict(error, queryClient, { queryKey: STATE_KEY });
      },
    );
  }
  function validPanel() {
    const invalid = panelFields.current?.querySelector<HTMLInputElement>(":invalid");
    if (!invalid) return true;
    invalid.reportValidity();
    return false;
  }
  function selectBlock(id: string | null) {
    if (!validPanel()) return;
    select(id);
    setNodes((current) =>
      current.map((node) => {
        const selected = node.id === id;
        return Boolean(node.selected) === selected ? node : { ...node, selected };
      }),
    );
    if (id) setPanelOpen(true);
  }
  const selected = graph.blocks.find((block) => block.id === selection);
  const panel = (
    <fieldset
      key={draftRevision}
      ref={panelFields}
      disabled={saving}
      aria-disabled={saving}
      aria-description={saving ? "Saving…" : undefined}
      className="min-w-0"
      onChange={() => setInvalidInputs(Boolean(panelFields.current?.querySelector(":invalid")))}
    >
      {selected ? (
        <BlockSettings
          key={selected.id}
          block={selected}
          graph={graph}
          agents={agents}
          onChange={(block) => {
            if (saveGuard.isRunning()) return;
            setNodes((current) =>
              current.map((node) => (node.id === block.id ? { ...node, data: { block } } : node)),
            );
            setServerProblems([]);
          }}
          onEdges={(next) => {
            if (saveGuard.isRunning()) return;
            setHistory((current) => recordGraph(current, serialized));
            setEdges((current) => mergeEdges(current, { ...graph, edges: next }));
            setServerProblems([]);
          }}
          onStart={() => {
            if (!saveGuard.isRunning()) setStartBlockId(selected.id);
          }}
          onDelete={removeSelected}
          onBack={() => selectBlock(null)}
        />
      ) : (
        <BlockPalette
          onAdd={add}
          count={nodes.length}
          maxSteps={maxSteps}
          onMaxSteps={(value) => {
            if (!saveGuard.isRunning()) setMaxSteps(value);
          }}
        />
      )}
    </fieldset>
  );
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <header className="flex shrink-0 flex-wrap items-center gap-2 border-b border-border p-3 md:px-4">
        <IconButton label="Back to flows" asChild>
          <Link to="/flows">
            <ArrowLeft />
          </Link>
        </IconButton>
        <Input
          aria-label="Flow name"
          className="min-w-0 flex-1 border-transparent bg-transparent font-semibold md:max-w-72"
          value={name}
          maxLength={NAME_MAX}
          disabled={saving}
          aria-disabled={saving}
          aria-description={saving ? "Saving…" : undefined}
          onChange={(event) => setName(event.target.value)}
        />
        <CanvasFloorSwitch flowId={flow.id} />
        <div className="flex w-full items-center gap-1 md:w-auto md:flex-1">
          <nav aria-label="Flow tabs" className="mr-auto flex gap-1">
            <Button
              variant={tab === "edit" ? "secondary" : "ghost"}
              size="sm"
              aria-current={tab === "edit" ? "page" : undefined}
              onClick={() => setSearch({})}
            >
              Edit
            </Button>
            <Button
              variant={tab === "runs" ? "secondary" : "ghost"}
              size="sm"
              aria-current={tab === "runs" ? "page" : undefined}
              onClick={() => {
                if (validPanel()) setSearch({ tab: "runs" });
              }}
            >
              Runs
            </Button>
          </nav>
          {tab === "edit" && (
            <>
              <IconButton
                label="Undo"
                aria-description={saving ? "Saving…" : undefined}
                disabledReason={
                  editLockReason ??
                  (!history.past.length && history.current === serialized
                    ? "Nothing to undo"
                    : undefined)
                }
                onClick={() => travel("undo")}
              >
                <Undo2 />
              </IconButton>
              <IconButton
                label="Redo"
                aria-description={saving ? "Saving…" : undefined}
                disabledReason={
                  editLockReason ?? (!history.future.length ? "Nothing to redo" : undefined)
                }
                onClick={() => travel("redo")}
              >
                <Redo2 />
              </IconButton>
              <IconButton
                label="Auto layout"
                aria-description={saving ? "Saving…" : undefined}
                disabledReason={editLockReason ?? (!nodes.length ? "Add a block first" : undefined)}
                onClick={() => {
                  if (saveGuard.isRunning()) return;
                  setHistory((current) => recordGraph(current, serialized));
                  const measured = new Map(
                    nodes.flatMap((node) =>
                      node.measured?.width && node.measured.height
                        ? [
                            [
                              node.id,
                              { width: node.measured.width, height: node.measured.height },
                            ] as const,
                          ]
                        : [],
                    ),
                  );
                  restore({ name, graph: autoLayout(graph, measured) });
                  requestAnimationFrame(fit);
                }}
              >
                <LayoutGrid />
              </IconButton>
              <IconButton
                label="Save flow"
                data-save-state={saving ? "saving" : dirty ? "unsaved" : "saved"}
                disabledReason={editLockReason ?? saveReason}
                onClick={() => void save()}
              >
                {dirty ? <Save /> : <Check />}
              </IconButton>
              {!wide && (
                <IconButton label="Block panel" onClick={() => setPanelOpen(true)}>
                  <PanelRight />
                </IconButton>
              )}
            </>
          )}
        </div>
      </header>
      {conflict && (
        <div
          role="status"
          className="flex flex-wrap items-center gap-2 border-b border-border bg-warning-tint px-4 py-2 text-meta"
        >
          Changed in another window.
          <details className="w-full">
            <summary className="cursor-pointer">Review current flow</summary>
            <div className="mt-2 grid max-h-48 gap-2 overflow-y-auto rounded-md border border-border bg-surface p-3">
              <h2 className="font-medium text-ui">{flow.name}</h2>
              {flow.graph.blocks
                .filter(
                  (block) =>
                    JSON.stringify(block) !==
                    JSON.stringify(saved.graph.blocks.find((before) => before.id === block.id)),
                )
                .map((block) => (
                  <div key={block.id}>
                    <h3 className="font-medium">{block.name}</h3>
                    <p>{blockSummary(block, agents)}</p>
                    {"prompt" in block && (
                      <p className="whitespace-pre-wrap break-words">{block.prompt}</p>
                    )}
                    {"instructions" in block && (
                      <p className="whitespace-pre-wrap break-words">{block.instructions}</p>
                    )}
                  </div>
                ))}
              {saved.graph.blocks
                .filter((block) => !flow.graph.blocks.some((current) => current.id === block.id))
                .map((block) => (
                  <p key={block.id}>Removed {block.name}</p>
                ))}
              {JSON.stringify(flow.graph.edges) !== JSON.stringify(saved.graph.edges) && (
                <p>Connections changed.</p>
              )}
              {flow.graph.startBlockId !== saved.graph.startBlockId && (
                <p>
                  Starts at{" "}
                  {flow.graph.blocks.find((block) => block.id === flow.graph.startBlockId)?.name ??
                    "no block"}
                  .
                </p>
              )}
              {flow.graph.maxSteps !== saved.graph.maxSteps && (
                <p>At most {flow.graph.maxSteps} steps.</p>
              )}
            </div>
          </details>
          <Button variant="outline" size="sm" onClick={() => setReloadOpen(true)}>
            Reload flow
          </Button>
        </div>
      )}
      {failure !== null && (
        <div role="alert" className="border-b border-border p-3 text-danger-foreground">
          <FailureMessage failure={describeFailure(failure)} />
        </div>
      )}
      {tab === "runs" ? (
        <FlowRuns flowId={flow.id} onRun={() => setRunOpen(true)} disabledReason={runReason} />
      ) : (
        <div className="flex min-h-0 flex-1">
          <div className="relative flex min-w-0 flex-1 flex-col">
            <FlowCanvas
              graph={graph}
              agents={agents}
              nodes={nodes}
              edges={edges}
              onNodesChange={onNodesChange}
              onNodeDragStart={() => setHistory((current) => recordGraph(current, serialized))}
              onEdgesChange={onEdgesChange}
              problems={problems}
              readOnly={saving}
              onInit={(instance) => {
                canvas.current = instance;
              }}
              onSelect={selectBlock}
              onConnect={({ source, target }) => {
                if (saveGuard.isRunning()) return;
                setHistory((current) => recordGraph(current, serialized));
                const block = graph.blocks.find((block) => block.id === source);
                const ports =
                  block &&
                  (block.type === "condition" || block.type === "loop" || block.type === "command")
                    ? PORTS[block.type]
                    : [];
                const label = ports.find(
                  (port) =>
                    !graph.edges.some((edge) => edge.from === source && edge.label === port),
                );
                setEdges((current) =>
                  mergeEdges(current, {
                    ...graph,
                    edges: [
                      ...graph.edges,
                      { id: newId(), from: source, to: target, ...(label ? { label } : {}) },
                    ],
                  }),
                );
              }}
            />
            {!nodes.length && (
              <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
                <EmptyState
                  className="pointer-events-auto"
                  headline="Add first block"
                  actions={[
                    <Button key="add" variant="outline" onClick={() => add("agent")}>
                      Add agent block
                    </Button>,
                    <Button key="describe" asChild variant="ghost">
                      <Link to={DESCRIBE_FLOW}>Describe it</Link>
                    </Button>,
                  ]}
                />
              </div>
            )}
            <div className="pointer-events-none absolute inset-x-2 bottom-4 flex flex-col items-center gap-2 pl-10">
              <Button
                className="pointer-events-auto"
                disabled={runReason !== null || saving}
                onClick={() => setRunOpen(true)}
              >
                <Play /> Run
              </Button>
              {runReason && (
                <span
                  className="max-w-full rounded-md border border-border bg-surface px-2 py-1 text-center text-meta text-muted-foreground"
                  role="status"
                >
                  {runReason}
                </span>
              )}
            </div>
          </div>
          {wide && (
            <aside
              aria-label="Block panel"
              className="w-80 shrink-0 overflow-y-auto border-l border-border"
            >
              {panel}
            </aside>
          )}
        </div>
      )}
      {!wide && (
        <Sheet
          open={
            panelOpen && tab === "edit" && !runOpen && !reloadOpen && blocker.state !== "blocked"
          }
          onOpenChange={(open) => {
            if (open || validPanel()) setPanelOpen(open);
          }}
        >
          <SheetContent className="gap-0 overflow-y-auto p-0 pt-12">
            <SheetTitle className="sr-only">Block panel</SheetTitle>
            <SheetDescription className="sr-only">
              Add blocks and change their settings.
            </SheetDescription>
            {panel}
          </SheetContent>
        </Sheet>
      )}
      <RunFlowDialog flow={saved} open={runOpen} onOpenChange={setRunOpen} />
      <ConfirmDialog
        actionGuard={saveGuard}
        open={blocker.state === "blocked"}
        onOpenChange={(open) => {
          if (!open && blocker.state === "blocked") blocker.reset();
        }}
        title="Leave without saving?"
        confirmLabel="Discard changes"
        onConfirm={async () => {
          if (blocker.state === "blocked") blocker.proceed();
        }}
      >
        Your changes to this flow will be lost.
      </ConfirmDialog>
      <ConfirmDialog
        actionGuard={saveGuard}
        open={reloadOpen}
        onOpenChange={setReloadOpen}
        title="Reload this flow?"
        confirmLabel="Reload flow"
        onConfirm={async () => {
          restore(flow);
          setSaved(flow);
          setHistory({
            past: [],
            current: JSON.stringify({ name: flow.name, graph: flow.graph }),
            future: [],
          });
        }}
      >
        Your edits will be replaced by the saved flow.
      </ConfirmDialog>
    </div>
  );
}
