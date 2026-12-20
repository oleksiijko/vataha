import type { Agent, FlowGraph, Project, RoomMessage, Task, Tip } from "@shared/contracts";
import { useQuery } from "@tanstack/react-query";
import { ArrowRight, Flag, Layers2, Maximize, Minus, Plus, TriangleAlert } from "lucide-react";
import type { ReactNode } from "react";
import { Link } from "react-router";
import { TaskSurface } from "@/features/board/TaskCard";
import { api } from "@/lib/api";
import { describeFailure } from "@/lib/failure";
import { cn } from "@/lib/utils";
import { Button } from "@/ui/button";
import { FailureMessage } from "@/ui/failure";
import { IconButton } from "@/ui/icon-button";
import { Truncated } from "@/ui/layout";
import { Popover, PopoverContent, PopoverTrigger } from "@/ui/popover";
import { statusLabel } from "@/ui/status";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/ui/tooltip";
import {
  DESK_CELL,
  deskState,
  deskTip,
  type FloorDesk,
  type FloorLayout,
  type FloorRoom,
  messageLines,
} from "./floor-model";
import { useFloorViewport } from "./use-floor-viewport";

interface FloorPlanProps {
  layout: FloorLayout;
  project: Project | null;
  tips: Tip[];
  messages: RoomMessage[];
  now: number;
  onOpen: (task: Task, from: HTMLElement | null) => void;
  onDelete: (task: Task, from: HTMLElement | null) => void;
  graph?: FlowGraph;
  roomStatus?: (room: FloorRoom) => ReactNode;
  roomDoor?: (room: FloorRoom) => ReactNode;
  onArrangeAgent?: (agent: Agent, room: FloorRoom) => void;
}

export function FloorPlan({
  layout,
  project,
  tips,
  messages,
  now,
  onOpen,
  onDelete,
  graph,
  roomDoor,
  roomStatus,
  onArrangeAgent,
}: FloorPlanProps) {
  const { viewport, zoom, fit, zoomIn, zoomOut, pan } = useFloorViewport(
    layout.width,
    layout.height,
  );
  const taskProps = { project, onOpen, onDelete };
  return (
    <div className="relative flex min-h-0 flex-1 flex-col bg-background" data-testid="floor-plan">
      <section
        ref={viewport}
        aria-label="Floor plan. Drag to pan; F to fit; Command plus or minus to zoom."
        {...pan}
        className="flex min-h-0 flex-1 touch-none overflow-auto overscroll-contain"
        data-testid="floor-viewport"
        onKeyDown={(event) => {
          if (!event.key.startsWith("Arrow") || event.altKey || event.metaKey || event.ctrlKey)
            return;
          const target = event.target;
          if (!(target instanceof HTMLElement) || !target.closest("[data-floor-dot]")) return;
          const dots = [
            ...event.currentTarget.querySelectorAll<HTMLElement>(
              "[data-floor-dot] a[data-task-card], [data-floor-dot] > button",
            ),
          ];
          const index = dots.indexOf(target);
          if (index < 0) return;
          const box = target.getBoundingClientRect();
          const horizontal = event.key === "ArrowLeft" || event.key === "ArrowRight";
          const direction = event.key === "ArrowLeft" || event.key === "ArrowUp" ? -1 : 1;
          const candidates = dots
            .filter((dot) => dot !== target)
            .map((dot) => {
              const candidate = dot.getBoundingClientRect();
              const along = horizontal ? candidate.x - box.x : candidate.y - box.y;
              const across = horizontal ? candidate.y - box.y : candidate.x - box.x;
              return {
                dot,
                along: along * direction,
                distance: Math.abs(along) + Math.abs(across) * 2,
              };
            })
            .filter((entry) => entry.along > 1)
            .sort((a, b) => a.distance - b.distance);
          const next = candidates[0]?.dot ?? dots[(index + direction + dots.length) % dots.length];
          event.preventDefault();
          next?.focus({ preventScroll: true });
          next?.scrollIntoView({ block: "nearest", inline: "nearest" });
        }}
      >
        <div
          className="m-auto shrink-0"
          style={{ width: layout.width * zoom, height: layout.height * zoom }}
        >
          <div
            className="relative origin-top-left"
            data-testid="floor-world"
            style={{ width: layout.width, height: layout.height, transform: `scale(${zoom})` }}
          >
            <ul aria-label="Rooms and agents">
              {layout.rooms.map((room) => {
                const tip = room.block
                  ? tips.find((tip) => tip.subject.kind === "block" && tip.subject.id === room.id)
                  : undefined;
                return (
                  <li
                    key={room.id}
                    data-floor-room={room.id}
                    className={cn(
                      "group/room absolute rounded-xl",
                      !room.open && "border border-border bg-surface",
                    )}
                    style={{ left: room.x, top: room.y, width: room.width, height: room.height }}
                  >
                    <h2
                      id={`floor-room-${room.id}`}
                      tabIndex={-1}
                      className={cn(
                        "absolute top-[16px] right-[40px] left-[24px] text-label text-muted-foreground focus-visible:outline-2 focus-visible:outline-ring",
                        room.open && "sr-only",
                      )}
                    >
                      <Truncated>{room.name}</Truncated>
                    </h2>
                    {roomStatus && (
                      <div className="absolute top-[36px] right-[24px] left-[24px] text-meta text-muted-foreground">
                        {roomStatus(room)}
                      </div>
                    )}
                    {tip && <TipMarker tip={tip} />}
                    <ul aria-label={`${room.name} agents`}>
                      {room.desks.map((desk) => (
                        <FloorAgent
                          key={desk.id}
                          desk={desk}
                          room={room}
                          now={now}
                          tip={deskTip(tips, desk)}
                          {...taskProps}
                          onArrangeAgent={onArrangeAgent}
                        />
                      ))}
                    </ul>
                    {roomDoor?.(room)}
                  </li>
                );
              })}
            </ul>
            <svg
              aria-hidden
              className="pointer-events-none absolute inset-0 overflow-visible"
              width={layout.width}
              height={layout.height}
            >
              {graph?.edges.map((edge) => {
                const from = layout.rooms.find((room) => room.id === edge.from);
                const to = layout.rooms.find((room) => room.id === edge.to);
                if (!from || !to) return null;
                return (
                  <line
                    key={edge.id}
                    data-testid="floor-connection"
                    x1={from.x + from.width}
                    y1={from.y + from.height / 2}
                    x2={to.x}
                    y2={to.y + to.height / 2}
                    stroke="var(--border)"
                    strokeWidth="1"
                    vectorEffect="non-scaling-stroke"
                  />
                );
              })}
              {messages.flatMap((message) =>
                messageLines(message, layout).map((line) => (
                  <line
                    key={`${message.id}-${line.taskId}`}
                    data-testid="floor-message"
                    className="floor-message"
                    x1={line.from.x}
                    y1={line.from.y}
                    x2={line.to.x}
                    y2={line.to.y}
                    stroke="var(--muted-foreground)"
                    strokeWidth="1"
                    vectorEffect="non-scaling-stroke"
                  />
                )),
              )}
            </svg>
            {graph && graph.edges.length > 0 && (
              <ul aria-label="Connections" className="pointer-events-none absolute inset-0">
                {graph.edges.map((edge) => {
                  const from = layout.rooms.find((room) => room.id === edge.from);
                  const to = layout.rooms.find((room) => room.id === edge.to);
                  if (!from || !to) return null;
                  const x = from.x + from.width;
                  const y = from.y + from.height / 2;
                  const targetY = to.y + to.height / 2;
                  const label = `${from.name} → ${to.name}${edge.label ? `: ${edge.label}` : ""}`;
                  return (
                    <li
                      key={edge.id}
                      className="absolute"
                      style={{ left: (x + to.x) / 2 - 12, top: (y + targetY) / 2 - 12 }}
                    >
                      <Tooltip>
                        <TooltipTrigger asChild>
                          <a
                            href={`#${encodeURIComponent(`floor-room-${to.id}`)}`}
                            aria-label={label}
                            className="pointer-events-auto flex size-[24px] items-center justify-center rounded-sm bg-background text-muted-foreground focus-visible:outline-2 focus-visible:outline-ring focus-visible:outline-offset-2"
                          >
                            <ArrowRight
                              aria-hidden
                              className="size-[14px]"
                              style={{
                                transform: `rotate(${Math.atan2(targetY - y, to.x - x)}rad)`,
                              }}
                            />
                          </a>
                        </TooltipTrigger>
                        <TooltipContent className="max-w-72 break-words">{label}</TooltipContent>
                      </Tooltip>
                    </li>
                  );
                })}
              </ul>
            )}
            <div
              className="absolute flex w-[64px] flex-col items-center gap-2 text-meta"
              style={{ left: layout.you.x - 32, top: layout.you.y - 8 }}
            >
              <span className="size-[16px] rounded-full bg-brand" aria-hidden />
              <span>You</span>
            </div>
            {layout.attention.length > 0 && (
              <ul
                aria-label="Flows needing you"
                className="absolute grid max-h-[144px] w-[224px] gap-1 overflow-auto"
                style={{ left: layout.you.x - 272, top: layout.you.y - 16 }}
              >
                {layout.attention.map((task) => (
                  <li key={task.id}>
                    <FlowAttention task={task} />
                  </li>
                ))}
              </ul>
            )}
            {layout.review.length > 0 && (
              <div
                className="absolute w-[224px]"
                style={{ left: layout.you.x + 48, top: layout.you.y - 16 }}
              >
                {layout.review.length > 3 && (
                  <Popover>
                    <PopoverTrigger asChild>
                      <button
                        type="button"
                        className="mb-1 rounded-sm text-meta text-muted-foreground underline underline-offset-2"
                        aria-label={`Show all ${layout.review.length} tasks in review`}
                      >
                        {layout.review.length} in review
                      </button>
                    </PopoverTrigger>
                    <PopoverContent
                      className="w-72 max-w-[calc(100vw-1rem)]"
                      side="top"
                      collisionPadding={8}
                    >
                      <ul
                        aria-label="All tasks in review"
                        className="grid max-h-64 gap-1 overflow-auto"
                      >
                        {layout.review.map((task) => (
                          <li key={task.id} data-focus-row={`all-review-${task.id}`}>
                            <button
                              type="button"
                              onClick={(event) => onOpen(task, event.currentTarget)}
                              className="block w-full truncate rounded-sm p-1 text-left hover:bg-accent"
                              aria-label={`Review ${task.title}`}
                            >
                              <Truncated>{task.title}</Truncated>
                            </button>
                          </li>
                        ))}
                      </ul>
                    </PopoverContent>
                  </Popover>
                )}
                <ul aria-label="Tasks in review" className="grid gap-1">
                  {layout.review.slice(0, 3).map((task) => (
                    <li key={task.id} data-focus-row={`review-${task.id}`}>
                      <TaskSurface
                        hoverSide="bottom"
                        showActivity
                        task={task}
                        {...taskProps}
                        showActions={false}
                        className="block truncate rounded-sm border border-border bg-surface px-2 py-1 text-meta hover:bg-accent"
                        label={`Review ${task.title}`}
                      >
                        <Truncated>{task.title}</Truncated>
                      </TaskSurface>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        </div>
      </section>
      <div
        className="flex shrink-0 items-center justify-center gap-1 border-t border-border bg-background px-3 py-2"
        role="toolbar"
        aria-label="Floor zoom"
      >
        <IconButton label="Zoom out" shortcut="⌘−" onClick={zoomOut}>
          <Minus />
        </IconButton>
        <output
          className="w-12 text-center text-meta text-muted-foreground tabular-nums"
          aria-label="Zoom"
        >
          {Math.round(zoom * 100)}%
        </output>
        <IconButton label="Zoom in" shortcut="⌘+" onClick={zoomIn}>
          <Plus />
        </IconButton>
        <IconButton label="Fit the plan" shortcut="F" onClick={fit}>
          <Maximize />
        </IconButton>
      </div>
    </div>
  );
}

function FloorAgent({
  desk,
  room,
  project,
  now,
  tip,
  onOpen,
  onDelete,
  onArrangeAgent,
}: {
  desk: FloorDesk;
  room: FloorRoom;
  project: Project | null;
  now: number;
  tip?: Tip;
  onOpen: FloorPlanProps["onOpen"];
  onDelete: FloorPlanProps["onDelete"];
  onArrangeAgent?: FloorPlanProps["onArrangeAgent"];
}) {
  const state = deskState(desk.tasks, now);
  const name = desk.agent?.name ?? "No agent";
  // Pixel geometry matches the layout model; the app's root font is 13 px.
  const contents = (
    <>
      {state.task?.status === "needs_you" && (
        <span
          className="absolute inset-x-0 top-0 flex items-center justify-center gap-1 text-meta text-warning-foreground"
          data-testid="floor-flag"
        >
          <Flag className="size-[14px] shrink-0 text-warning" />
          <Truncated>{state.label}</Truncated>
        </span>
      )}
      <span
        className="absolute top-[24px] left-[44px] flex h-[40px] w-[56px] items-center justify-center rounded-lg border border-border bg-surface-2"
        aria-hidden
      >
        <span
          className={cn(
            "relative size-[16px] rounded-full",
            state.task?.status === "working" &&
              "after:absolute after:-inset-1 after:rounded-full after:border after:border-info",
            state.pulse && "after:animate-status-pulse",
          )}
          style={{
            backgroundColor: desk.agent
              ? `var(--agent-${desk.agent.color})`
              : "var(--muted-foreground)",
          }}
          data-testid="agent-dot"
          data-pulsing={state.pulse}
        />
      </span>
      <Truncated className="absolute inset-x-2 top-[76px] text-center text-ui">
        <bdi>{name}</bdi>
      </Truncated>
      {state.todo > 0 && (
        <span
          className="absolute top-[36px] right-[12px] flex items-center gap-0.5 text-meta text-muted-foreground"
          data-testid="floor-todo"
          role="img"
          aria-label={`${state.todo} to do`}
        >
          <Layers2 className="size-[14px]" />
          {state.todo}
        </span>
      )}
    </>
  );
  return (
    <li
      className="absolute"
      data-floor-dot={desk.id}
      data-focus-row={`${room.id}-${desk.id}`}
      data-status={state.task?.status}
      style={{
        left: desk.x - room.x,
        top: desk.y - room.y,
        width: DESK_CELL.width,
        height: DESK_CELL.height,
      }}
    >
      {state.task ? (
        <TaskSurface
          hoverSide="bottom"
          showActivity
          task={state.task}
          project={project}
          onOpen={onOpen}
          onDelete={onDelete}
          showActions={false}
          label={`${name}: ${state.label}${state.quiet ? `, ${state.quiet}` : ""}. ${state.task.title}`}
          className="relative block h-[112px] w-full rounded-lg hover:bg-accent/40"
        >
          {contents}
        </TaskSurface>
      ) : desk.agent && onArrangeAgent ? (
        <button
          type="button"
          className="relative block h-full w-full cursor-pointer rounded-lg hover:bg-accent/40"
          aria-label={`Arrange ${name} in ${room.name}`}
          onClick={() => {
            if (desk.agent) onArrangeAgent(desk.agent, room);
          }}
        >
          {contents}
        </button>
      ) : (
        <div className="relative h-full w-full">{contents}</div>
      )}
      {tip && <TipMarker tip={tip} />}
    </li>
  );
}

function TipMarker({ tip }: { tip: Tip }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Link
          to={`/advisor?tip=${encodeURIComponent(tip.id)}`}
          aria-label={`Advisor tip: ${tip.title}`}
          className="absolute top-[8px] right-[8px] flex size-[24px] items-center justify-center rounded-sm text-warning"
          data-testid="floor-tip"
        >
          <TriangleAlert className="size-[16px]" />
        </Link>
      </TooltipTrigger>
      <TooltipContent className="max-w-72">{tip.title}</TooltipContent>
    </Tooltip>
  );
}

function FlowAttention({ task }: { task: Task }) {
  const query = useQuery({
    queryKey: ["flow-runs", "task", task.id],
    queryFn: ({ signal }) => api.flowRuns.list({ taskId: task.id }, signal),
    refetchOnMount: "always",
  });
  const run = query.data?.runs[0];
  return (
    <div className="rounded-sm border border-warning bg-surface px-2 py-1 text-meta">
      <span className="flex items-center gap-1 text-warning-foreground">
        <Flag className="size-3 shrink-0" />
        {statusLabel(task.status, task.attention)}
      </span>
      {run ? (
        <Link to={`/flow-runs/${run.id}`} className="block rounded-sm hover:bg-accent">
          <Truncated>{task.title}</Truncated>
          <Truncated className="text-muted-foreground">{task.attention?.detail}</Truncated>
        </Link>
      ) : query.error ? (
        <>
          <FailureMessage failure={describeFailure(query.error)} />
          <Button variant="ghost" size="sm" onClick={() => void query.refetch()}>
            Try again
          </Button>
        </>
      ) : (
        <span role="status">{query.isPending ? "Loading run…" : "Run not found"}</span>
      )}
    </div>
  );
}
