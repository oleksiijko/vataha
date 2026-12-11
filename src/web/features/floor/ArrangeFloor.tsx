import type { Agent, Flow, FlowGraph, Project, Task, Tip } from "@shared/contracts";
import { PORTS } from "@shared/flow-graph";
import { ArrowRight, Play } from "lucide-react";
import { Toolbar } from "radix-ui";
import { useMemo, useRef, useState } from "react";
import { Link, useNavigate } from "react-router";
import { toast } from "sonner";
import { ApiError, api } from "@/lib/api";
import { setCurrentProjectId } from "@/lib/current-project";
import { applyLocally, queryClient, readAgain, STATE_KEY } from "@/lib/data";
import { describeFailure, type Failure } from "@/lib/failure";
import { useGuardedAction } from "@/lib/guarded-action";
import { Button } from "@/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/ui/dialog";
import { FailureMessage, toastFailure } from "@/ui/failure";
import { Field } from "@/ui/field";
import { Hint } from "@/ui/help";
import { Input } from "@/ui/input";
import { PageHeader, Truncated } from "@/ui/layout";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/ui/select";
import { EmptyState } from "@/ui/states";
import { Textarea } from "@/ui/textarea";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/ui/tooltip";
import { assignAgent, assignmentProblem } from "./arrange-model";
import { FloorPlan } from "./FloorPlan";
import { arrangeLayout, type FloorRoom } from "./floor-model";

type Source = { kind: "agent" | "door"; id: string };
interface Intent {
  flow: Flow;
  source: Source;
  roomId: string;
}

export function ArrangeFloor({
  flow,
  agents,
  projects,
  project,
  tips,
  onOpen,
  onDelete,
}: {
  flow: Flow;
  agents: Agent[];
  projects: Project[];
  project: Project | null;
  tips: Tip[];
  onOpen: (task: Task, from: HTMLElement | null) => void;
  onDelete: (task: Task, from: HTMLElement | null) => void;
}) {
  const layout = useMemo(() => arrangeLayout(flow.graph, agents), [flow.graph, agents]);
  const guard = useGuardedAction();
  const [failure, setFailure] = useState<Failure | null>(null);
  const [intent, setIntent] = useState<Intent | null>(null);
  const [running, setRunning] = useState(false);
  const drag = useRef<{ flow: Flow; source: Source; x: number; y: number; moved: boolean } | null>(
    null,
  );
  const suppressClick = useRef(false);

  const save = (base: Flow, graph: FlowGraph) => {
    if (guard.isRunning()) return;
    setFailure(null);
    void guard.run(
      async () => {
        const next = await api.flows.update(base.id, { graph, expectedRevision: base.revision });
        applyLocally({ t: "flow.updated", flow: next });
        setIntent(null);
      },
      async (error) => {
        const conflict = error instanceof ApiError && error.status === 409;
        setFailure(describeFailure(error));
        if (conflict) {
          setIntent(null);
          toast("The flow changed. Your move was not saved.");
          try {
            await readAgain(queryClient, { queryKey: STATE_KEY });
          } catch (reloadError) {
            setFailure(describeFailure(reloadError));
          }
        }
      },
    );
  };

  const drop = (base: Flow, source: Source, roomId: string) => {
    if (guard.isRunning()) return;
    const room = base.graph.blocks.find((block) => block.id === roomId);
    if (!room) return;
    if (source.kind === "door") {
      if (source.id !== roomId) setIntent({ flow: base, source, roomId });
      return;
    }
    const problem = assignmentProblem(room, source.id);
    if (problem) {
      setFailure({ message: problem, details: null });
      return;
    }
    if (room.type === "debate") {
      setIntent({ flow: base, source, roomId });
      return;
    }
    save(base, assignAgent(base.graph, roomId, source.id));
  };

  const dragProps = (source: Source) => ({
    onPointerDown(event: React.PointerEvent<HTMLButtonElement>) {
      if (event.button !== 0 || guard.isRunning()) return;
      event.stopPropagation();
      suppressClick.current = false;
      drag.current = { flow, source, x: event.clientX, y: event.clientY, moved: false };
      event.currentTarget.setPointerCapture(event.pointerId);
    },
    onPointerMove(event: React.PointerEvent<HTMLButtonElement>) {
      const current = drag.current;
      if (current && Math.hypot(event.clientX - current.x, event.clientY - current.y) > 6)
        current.moved = true;
    },
    onPointerUp(event: React.PointerEvent<HTMLButtonElement>) {
      const current = drag.current;
      drag.current = null;
      if (!current?.moved) return;
      suppressClick.current = true;
      const roomId = document
        .elementFromPoint(event.clientX, event.clientY)
        ?.closest<HTMLElement>("[data-floor-room]")?.dataset.floorRoom;
      if (roomId) drop(current.flow, current.source, roomId);
    },
    onPointerCancel() {
      drag.current = null;
      suppressClick.current = true;
    },
    onClick() {
      if (suppressClick.current) {
        suppressClick.current = false;
        return;
      }
      if (!guard.isRunning()) setIntent({ flow, source, roomId: "" });
    },
  });

  const door = (room: FloorRoom) => (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          aria-label={`Connect from ${room.name}`}
          aria-disabled={guard.busy}
          {...dragProps({ kind: "door", id: room.id })}
          className="absolute top-1/2 -right-[6px] size-[12px] -translate-y-1/2 touch-none cursor-crosshair rounded-sm border border-border bg-raised opacity-0 focus:opacity-100 group-focus-within/room:opacity-100 group-hover/room:opacity-100 aria-disabled:opacity-40 [@media(hover:none)]:opacity-100"
        />
      </TooltipTrigger>
      <TooltipContent>Connect from {room.name}</TooltipContent>
    </Tooltip>
  );

  return (
    <>
      <PageHeader
        className="h-auto min-h-14 gap-2 px-3 py-2 sm:px-6"
        title={
          <span className="flex items-center gap-2">
            <Truncated>{flow.name}</Truncated>
            <span className="text-meta text-muted-foreground">Floor</span>
          </span>
        }
        action={
          <Tooltip>
            <TooltipTrigger asChild>
              <span tabIndex={flow.graph.blocks.length === 0 ? 0 : undefined}>
                <Button
                  disabled={flow.graph.blocks.length === 0 || guard.busy}
                  onClick={() => setRunning(true)}
                >
                  <Play />
                  Run
                </Button>
              </span>
            </TooltipTrigger>
            <TooltipContent>
              {flow.graph.blocks.length === 0 ? "Add a block in the flow first." : "Run this flow"}
            </TooltipContent>
          </Tooltip>
        }
      />
      {failure && (
        <div role="alert" className="border-b border-border bg-warning-tint px-4 py-2 text-ui">
          <FailureMessage failure={failure} />
        </div>
      )}
      {layout.rooms.length > 0 ? (
        <FloorPlan
          layout={layout}
          project={project}
          tips={tips}
          messages={[]}
          now={Date.now()}
          onOpen={onOpen}
          onDelete={onDelete}
          graph={flow.graph}
          roomDoor={door}
          onArrangeAgent={(agent, room) =>
            setIntent({ flow, source: { kind: "agent", id: agent.id }, roomId: room.id })
          }
        />
      ) : (
        <EmptyState
          headline="No blocks to arrange"
          actions={[
            <Button key="flow" variant="outline" asChild>
              <Link to={`/flows/${flow.id}`}>Open flow</Link>
            </Button>,
          ]}
        />
      )}
      <div className="flex shrink-0 items-center gap-3 border-t border-border bg-background p-3">
        <Hint label="Arrange agents">
          Drag an agent into a room, or select one to choose its room. Drag a room's door to connect
          it, or select the door to choose a destination.
        </Hint>
        <Toolbar.Root
          className="flex min-w-0 flex-1 gap-2 overflow-x-auto py-1"
          aria-label="Agents to arrange"
          orientation="horizontal"
        >
          {agents.map((agent) => (
            <Toolbar.Button
              key={agent.id}
              type="button"
              aria-label={`Place ${agent.name}`}
              aria-disabled={guard.busy}
              {...dragProps({ kind: "agent", id: agent.id })}
              className="flex max-w-36 shrink-0 touch-none cursor-grab flex-col items-center gap-1 rounded-md px-3 py-1 text-meta hover:bg-accent aria-disabled:opacity-50"
            >
              <span
                aria-hidden
                className="size-[16px] shrink-0 rounded-full"
                style={{ backgroundColor: `var(--agent-${agent.color})` }}
              />
              <Truncated className="max-w-full">{agent.name}</Truncated>
            </Toolbar.Button>
          ))}
          {agents.length === 0 && (
            <Toolbar.Link asChild>
              <Link className="text-ui underline" to="/agents">
                Create an agent
              </Link>
            </Toolbar.Link>
          )}
        </Toolbar.Root>
      </div>
      {intent && (
        <ArrangeDialog
          key={`${intent.source.kind}-${intent.source.id}-${intent.roomId}`}
          intent={intent}
          agents={agents}
          busy={guard.busy}
          failure={failure}
          onClose={() => setIntent(null)}
          onSave={save}
        />
      )}
      {running && (
        <RunDialog
          flow={flow}
          projects={projects}
          project={project}
          onClose={() => setRunning(false)}
        />
      )}
    </>
  );
}

function ArrangeDialog({
  intent,
  agents,
  busy,
  failure,
  onClose,
  onSave,
}: {
  intent: Intent;
  agents: Agent[];
  busy: boolean;
  failure: Failure | null;
  onClose: () => void;
  onSave: (base: Flow, graph: FlowGraph) => void;
}) {
  const [roomId, setRoomId] = useState(intent.roomId);
  const [role, setRole] = useState<"author" | "critic">("author");
  const [label, setLabel] = useState("");
  const source = intent.flow.graph.blocks.find((block) => block.id === intent.source.id);
  const room = intent.flow.graph.blocks.find((block) => block.id === roomId);
  const placing = intent.source.kind === "agent";
  const agent = agents.find((agent) => agent.id === intent.source.id);
  const problem = placing && room ? assignmentProblem(room, intent.source.id) : null;
  const ports = source && source.type in PORTS ? PORTS[source.type as keyof typeof PORTS] : null;
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
    >
      <DialogContent className="grid-cols-1">
        <DialogHeader>
          <DialogTitle className="break-words">
            {placing ? `Place ${agent?.name ?? "agent"}` : `Connect from ${source?.name ?? "room"}`}
          </DialogTitle>
        </DialogHeader>
        <form
          className="grid min-w-0 gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            if (!room || busy || problem) return;
            const graph = intent.flow.graph;
            if (placing) onSave(intent.flow, assignAgent(graph, room.id, intent.source.id, role));
            else
              onSave(intent.flow, {
                ...graph,
                edges: [
                  ...graph.edges,
                  {
                    id: crypto.randomUUID(),
                    from: intent.source.id,
                    to: room.id,
                    ...(label.trim() ? { label: label.trim() } : {}),
                  },
                ],
              });
          }}
        >
          <Field id="arrange-room" label="Room" error={problem ?? undefined}>
            <Select value={roomId} onValueChange={setRoomId} disabled={busy}>
              <SelectTrigger
                id="arrange-room"
                className="w-full min-w-0 [&>span:first-child]:min-w-0 [&>span:first-child]:truncate"
              >
                <SelectValue placeholder="Choose a room" />
              </SelectTrigger>
              <SelectContent className="max-w-[calc(100vw-2rem)]">
                {intent.flow.graph.blocks
                  .filter((block) => placing || block.id !== intent.source.id)
                  .map((block) => (
                    <SelectItem
                      key={block.id}
                      value={block.id}
                      className="[&>span:first-child]:truncate"
                      title={block.name}
                    >
                      {block.name}
                    </SelectItem>
                  ))}
              </SelectContent>
            </Select>
          </Field>
          {placing && room?.type === "debate" && (
            <Field id="arrange-role" label="Role">
              <Select
                value={role}
                onValueChange={(value) => {
                  if (value === "author" || value === "critic") setRole(value);
                }}
                disabled={busy}
              >
                <SelectTrigger id="arrange-role">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="author">Author</SelectItem>
                  <SelectItem value="critic">Critic</SelectItem>
                </SelectContent>
              </Select>
            </Field>
          )}
          {!placing && (
            <Field id="connection-label" label="Way on" labelNote={ports ? undefined : "optional"}>
              {ports ? (
                <Select value={label} onValueChange={setLabel} disabled={busy}>
                  <SelectTrigger id="connection-label">
                    <SelectValue placeholder="Choose a way" />
                  </SelectTrigger>
                  <SelectContent>
                    {ports.map((port) => (
                      <SelectItem key={port} value={port}>
                        {port}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              ) : (
                <Input
                  id="connection-label"
                  value={label}
                  onChange={(event) => setLabel(event.target.value)}
                  disabled={busy}
                />
              )}
            </Field>
          )}
          {failure && (
            <div role="alert">
              <FailureMessage failure={failure} />
            </div>
          )}
          <DialogFooter>
            <Button variant="ghost" type="button" disabled={busy} onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={busy || !room || !!problem || (!!ports && !label)}>
              {busy ? "Saving…" : placing ? "Place agent" : "Connect"}
              <ArrowRight />
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function RunDialog({
  flow,
  projects,
  project,
  onClose,
}: {
  flow: Flow;
  projects: Project[];
  project: Project | null;
  onClose: () => void;
}) {
  const [projectId, setProjectId] = useState(project?.id ?? "");
  const [goal, setGoal] = useState("");
  const [failure, setFailure] = useState<Failure | null>(null);
  const guard = useGuardedAction();
  const navigate = useNavigate();
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !guard.busy) onClose();
      }}
    >
      <DialogContent className="grid-cols-1">
        <DialogHeader>
          <DialogTitle className="break-words">Run {flow.name}</DialogTitle>
        </DialogHeader>
        <form
          className="grid min-w-0 gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            if (!goal.trim() || !projectId) return;
            setFailure(null);
            void guard.run(
              async () => {
                await api.flows.run(flow.id, { projectId, goal: goal.trim() });
                setCurrentProjectId(projectId);
                navigate("/floor");
                toast("Flow started");
                try {
                  await readAgain(queryClient, { queryKey: STATE_KEY });
                } catch (error) {
                  toastFailure("Flow started, but the Floor could not refresh", error);
                }
              },
              (error) => setFailure(describeFailure(error)),
            );
          }}
        >
          <Field id="run-project" label="Project">
            <Select value={projectId} onValueChange={setProjectId} disabled={guard.busy}>
              <SelectTrigger
                id="run-project"
                className="w-full min-w-0 [&>span:first-child]:min-w-0 [&>span:first-child]:truncate"
              >
                <SelectValue placeholder="Choose a project" />
              </SelectTrigger>
              <SelectContent className="max-w-[calc(100vw-2rem)]">
                {projects.map((project) => (
                  <SelectItem
                    key={project.id}
                    value={project.id}
                    className="[&>span:first-child]:truncate"
                    title={project.name}
                  >
                    {project.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
          <Field id="run-goal" label="Goal">
            <Textarea
              id="run-goal"
              value={goal}
              onChange={(event) => setGoal(event.target.value)}
              disabled={guard.busy}
              required
            />
          </Field>
          {failure && (
            <div role="alert">
              <FailureMessage failure={failure} />
            </div>
          )}
          <DialogFooter>
            <Button type="button" variant="ghost" disabled={guard.busy} onClick={onClose}>
              Cancel
            </Button>
            <Button disabled={guard.busy || !goal.trim() || !projectId} type="submit">
              {guard.busy ? "Starting…" : "Run"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
