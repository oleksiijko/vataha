import type { Agent, Assembly, AssemblyPart, Project, Task } from "@shared/contracts";
import {
  Archive,
  CircleCheck,
  Ellipsis,
  ExternalLink,
  Mail,
  Play,
  RotateCcw,
  Square,
  Trash2,
} from "lucide-react";
import type * as React from "react";
import { memo, useRef, useState } from "react";
import { Link, useNavigate } from "react-router";
import { landedCount, PART_STATE } from "@/features/assembly/model";
import { PartStatus } from "@/features/assembly/PartStatus";
import { api } from "@/lib/api";
import { applyLocally } from "@/lib/data";
import { gitStatusLine } from "@/lib/git";
import { useGuardedAction } from "@/lib/guarded-action";
import { hasUnread } from "@/lib/task-read";
import { relativeTime, useNow } from "@/lib/time";
import { cn } from "@/lib/utils";
import { Badge } from "@/ui/badge";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuShortcut,
  ContextMenuTrigger,
} from "@/ui/context-menu";
import { toastFailure } from "@/ui/failure";
import { GitChip } from "@/ui/git";
import { HoverCard, HoverCardContent, HoverCardTrigger } from "@/ui/hover-card";
import { IconButton } from "@/ui/icon-button";
import { AgentAvatar } from "@/ui/identity";
import { Truncated } from "@/ui/layout";
import { LiveLine, needsYouEdge, StatusGlyph, statusLabel } from "@/ui/status";
import { UnreadMarker } from "@/ui/unread";
import { canDropDone, taskActions } from "./board-model";
import { runTaskCommand } from "./task-actions";

type TaskCardProps = {
  task: Task;
  agent: Agent | null;
  project: Project | null;
  /** Asks to delete; the board owns the confirmation. */
  onDelete: (task: Task, card: HTMLElement | null) => void;
  assembly?: Assembly;
  part?: AssemblyPart;
  family?: readonly Task[];
  onDragTask?: (task: Task | null) => void;
};

/** Keys that open the card's menu from the keyboard (the Menu key opens it natively). */
const isMenuKey = (event: React.KeyboardEvent) =>
  (event.key === "F10" && event.shiftKey) || event.key === ".";

/** Items whose action cannot run now stay in the arrow order and say why (aria-describedby). */
const unavailable = (reason: string | undefined, reasonId: string) =>
  reason
    ? {
        "aria-disabled": true,
        "aria-describedby": reasonId,
        className: "aria-disabled:cursor-not-allowed aria-disabled:opacity-50",
      }
    : {};

/**
 * A task on the board. Click opens it, hovering shows the facts, and the actions are in a
 * menu: the ⋯ button (shown on hover and card focus, always without hover; not a Tab stop),
 * a right-click, or Shift+F10 / "." on a focused card.
 */
export const TaskCard = memo(function TaskCard({
  task,
  agent,
  project,
  onDelete,
  assembly,
  part,
  family = [],
  onDragTask,
}: TaskCardProps) {
  const needsYou = task.status === "needs_you";
  return (
    <TaskSurface
      task={task}
      project={project}
      onDelete={onDelete}
      assembly={assembly}
      family={family}
      onDragTask={onDragTask}
      hoverSide={assembly ? "bottom" : "right"}
      className={cn(
        "relative flex flex-col gap-2 rounded-lg border border-border bg-surface p-3 text-left transition-colors hover:border-muted-foreground/50 data-[state=open]:border-muted-foreground/50",
        needsYou && needsYouEdge,
      )}
    >
      <span className="flex min-w-0 items-start gap-2 pr-6">
        <StatusGlyph status={task.status} attention={task.attention} className="mt-0.5" />
        <Truncated className="line-clamp-2 min-w-0 whitespace-normal font-medium text-ui break-words">
          {task.title}
        </Truncated>
        {task.linkedTaskIds?.length ? (
          <span className="shrink-0 text-meta text-muted-foreground">
            {task.linkedTaskIds.length + 1} projects
          </span>
        ) : null}
        <UnreadMarker unread={hasUnread(task)} />
      </span>
      {assembly ? (
        <span className="flex items-center gap-2 text-meta text-muted-foreground">
          {landedCount(assembly.parts)}
          <GitChip task={task} />
          {assembly.parts.some((entry) => entry.state === "conflict" || entry.state === "held") && (
            <span className="ml-auto flex items-center gap-1.5">
              <span aria-hidden className="size-2 rounded-full bg-warning" />
              <span className="sr-only">Integration needs you</span>
            </span>
          )}
        </span>
      ) : part ? (
        <PartStatus state={part.state} />
      ) : (
        <CardMeta task={task} agent={agent} />
      )}
      {needsYou && task.attention?.detail && (
        <span className="line-clamp-2 text-meta text-muted-foreground break-words">
          {task.attention.detail}
        </span>
      )}
    </TaskSurface>
  );
});

/** The Board and Floor share the same hover facts, shortcuts, menu and focus return. */
export function TaskSurface({
  task,
  project,
  onDelete,
  onOpen,
  children,
  className,
  label,
  showActions = true,
  hoverSide = "right",
  showActivity = false,
  assembly,
  family = [],
  onDragTask,
}: Omit<TaskCardProps, "agent"> & {
  onOpen?: (task: Task, from: HTMLElement | null) => void;
  children: React.ReactNode;
  className?: string;
  label?: string;
  showActions?: boolean;
  hoverSide?: React.ComponentProps<typeof HoverCardContent>["side"];
  showActivity?: boolean;
}) {
  const ref = useRef<HTMLAnchorElement>(null);
  /** What opened the menu, so focus goes back there when it closes. */
  const opener = useRef<HTMLElement | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [hoverOpen, setHoverOpen] = useState(false);
  const navigate = useNavigate();
  const actions = taskActions(task);
  const readAction = useGuardedAction();
  const runReason = actions.run?.disabledReason;
  const doneReason = actions.markDone?.disabledReason;

  /** Opens the card's context menu under `from` (the card itself by default). */
  const openMenu = (from: HTMLElement | null) => {
    const card = ref.current;
    if (!card) return;
    opener.current = from ?? card;
    const box = (from ?? card).getBoundingClientRect();
    card.dispatchEvent(
      new MouseEvent("contextmenu", {
        bubbles: true,
        cancelable: true,
        clientX: from ? box.left : box.left + 12,
        clientY: from ? box.bottom : box.bottom - 4,
      }),
    );
  };

  const onKeyDown = (event: React.KeyboardEvent<HTMLAnchorElement>) => {
    if (event.altKey || event.metaKey || event.ctrlKey) return;
    if (isMenuKey(event)) {
      event.preventDefault();
      openMenu(null);
    } else if (event.key === "Delete" || event.key === "Backspace") {
      event.preventDefault();
      onDelete(task, ref.current);
    }
  };

  return (
    <div className="group/card relative">
      <ContextMenu
        onOpenChange={(open) => {
          setMenuOpen(open);
          if (open) setHoverOpen(false);
          // A right-click opens it without `openMenu`: focus then goes back to the card.
          if (open) opener.current ??= ref.current;
        }}
      >
        <HoverCard open={hoverOpen && !menuOpen} onOpenChange={setHoverOpen}>
          <ContextMenuTrigger asChild>
            <HoverCardTrigger asChild>
              <Link
                ref={ref}
                draggable={Boolean(onDragTask && canDropDone(task))}
                onDragStart={(event) => {
                  if (!onDragTask || !canDropDone(task)) {
                    event.preventDefault();
                    return;
                  }
                  setHoverOpen(false);
                  event.dataTransfer.effectAllowed = "move";
                  event.dataTransfer.setData("text/plain", task.id);
                  onDragTask(task);
                }}
                onDragEnd={() => onDragTask?.(null)}
                to={`/tasks/${task.id}`}
                data-task-card={task.id}
                data-testid="task-card"
                aria-keyshortcuts="Shift+F10 . Delete Backspace"
                onKeyDown={onKeyDown}
                aria-label={label}
                onClick={(event) => {
                  setHoverOpen(false);
                  if (!onOpen || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey)
                    return;
                  event.preventDefault();
                  onOpen(task, event.currentTarget);
                }}
                className={className}
              >
                {children}
              </Link>
            </HoverCardTrigger>
          </ContextMenuTrigger>
          <TaskHoverCard
            task={task}
            project={project}
            assembly={assembly}
            family={family}
            side={hoverSide}
            showActivity={showActivity}
          />
        </HoverCard>
        <ContextMenuContent
          className="w-52"
          onCloseAutoFocus={(event) => {
            // Back to what opened it, so the keyboard user keeps their place.
            event.preventDefault();
            const back = opener.current?.isConnected ? opener.current : ref.current;
            opener.current = null;
            back?.focus({ preventScroll: true });
          }}
        >
          <ContextMenuItem
            onSelect={() => (onOpen ? onOpen(task, ref.current) : navigate(`/tasks/${task.id}`))}
          >
            <ExternalLink />
            Open
            <ContextMenuShortcut>↵</ContextMenuShortcut>
          </ContextMenuItem>
          {actions.run && (
            <ContextMenuItem
              {...unavailable(runReason, `${task.id}-run-reason`)}
              onSelect={(event) => {
                if (runReason) event.preventDefault();
                else if (actions.run)
                  void runTaskCommand(
                    task,
                    actions.run.kind,
                    `Could not ${actions.run.label.toLowerCase()} the task`,
                  );
              }}
            >
              {actions.run.kind === "start" ? (
                <Play />
              ) : actions.run.kind === "stop" ? (
                <Square />
              ) : (
                <RotateCcw />
              )}
              {actions.run.label}
            </ContextMenuItem>
          )}
          {runReason && (
            <p id={`${task.id}-run-reason`} className="px-2 pb-1 text-meta text-muted-foreground">
              {runReason}
            </p>
          )}
          {actions.markDone && (
            <>
              <ContextMenuItem
                {...unavailable(doneReason, `${task.id}-done-reason`)}
                onSelect={(event) => {
                  if (doneReason) event.preventDefault();
                  else void runTaskCommand(task, "markDone");
                }}
              >
                <CircleCheck />
                Mark done
              </ContextMenuItem>
              {doneReason && (
                <p
                  id={`${task.id}-done-reason`}
                  className="px-2 pb-1 text-meta text-muted-foreground"
                >
                  {doneReason}
                </p>
              )}
            </>
          )}
          <ContextMenuSeparator />
          {task.readState.outputSeq > 0 && !hasUnread(task) && (
            <ContextMenuItem
              disabled={readAction.busy}
              onSelect={() =>
                void readAction.run(
                  async () => {
                    const readState = await api.tasks.unread(task.id, task.readState.revision);
                    applyLocally({ t: "task.read", taskId: task.id, readState });
                  },
                  (error) => toastFailure("Could not mark the task unread", error),
                )
              }
            >
              <Mail />
              Mark as unread
            </ContextMenuItem>
          )}
          <ContextMenuItem onSelect={() => void runTaskCommand(task, "archive")}>
            <Archive />
            Archive
          </ContextMenuItem>
          <ContextMenuItem variant="destructive" onSelect={() => onDelete(task, ref.current)}>
            <Trash2 />
            Delete
            <ContextMenuShortcut>Del</ContextMenuShortcut>
          </ContextMenuItem>
        </ContextMenuContent>
      </ContextMenu>
      {/* Not a Tab stop: the cards move with the arrow keys, and "." opens this menu. */}
      {showActions && (
        <IconButton
          label="Task actions"
          shortcut="."
          tabIndex={-1}
          size="icon-sm"
          aria-haspopup="menu"
          aria-expanded={menuOpen}
          className={cn(
            "absolute top-2 right-2 opacity-0 focus-visible:opacity-100 group-focus-within/card:opacity-100 group-hover/card:opacity-100 [@media(hover:none)]:opacity-100",
            menuOpen && "opacity-100",
          )}
          onClick={(event) => openMenu(event.currentTarget)}
        >
          <Ellipsis />
        </IconButton>
      )}
    </div>
  );
}

/** Keep the agent visible as its activity changes. */
function CardMeta({ task, agent }: { task: Task; agent: Agent | null }) {
  const now = useNow(30_000);
  const chip =
    task.status === "needs_you" ? (
      <Badge variant="warning">{statusLabel(task.status, task.attention)}</Badge>
    ) : task.status === "review" && task.checks?.status === "failed" ? (
      <Badge variant="danger">Checks failed</Badge>
    ) : null;
  return (
    <>
      <span className="flex min-w-0 items-center gap-1.5 text-meta text-muted-foreground">
        {agent ? (
          <>
            <AgentAvatar name={agent.name} color={agent.color} size="sm" />
            <Truncated className="min-w-0">{agent.name}</Truncated>
          </>
        ) : (
          <Truncated className="min-w-0">No agent</Truncated>
        )}
        {task.status !== "working" && (
          <span className="ml-auto shrink-0 tabular-nums">{relativeTime(task.updatedAt, now)}</span>
        )}
      </span>
      {task.status === "working" ? (
        <LiveLine text={task.activity} lastEventAt={task.activityAt} className="block" />
      ) : (
        <span className="flex min-w-0 flex-wrap items-center gap-1 empty:hidden [&>*]:max-w-full">
          {chip}
          <GitChip task={task} />
        </span>
      )}
    </>
  );
}

const PROMPT_LINES = 4;

function TaskHoverCard({
  task,
  project,
  assembly,
  family,
  side,
  showActivity,
}: {
  task: Task;
  project: Project | null;
  assembly?: Assembly;
  family: readonly Task[];
  side: React.ComponentProps<typeof HoverCardContent>["side"];
  showActivity: boolean;
}) {
  const lines = task.prompt.split("\n").filter((line) => line.trim() !== "");
  const shown = lines.slice(0, PROMPT_LINES).join("\n");
  const gitLine = gitStatusLine(task);
  return (
    <HoverCardContent
      side={side}
      align="start"
      collisionPadding={assembly || showActivity ? 8 : undefined}
      className={cn("grid w-72 gap-2 text-ui", showActivity && "max-w-[calc(100vw-1rem)]")}
    >
      {hasUnread(task) && (
        <p className="flex items-center gap-2 text-meta">
          <UnreadMarker unread />
          <span aria-hidden>New messages</span>
        </p>
      )}
      <p className="line-clamp-4 whitespace-pre-line break-words">
        {shown}
        {lines.length > PROMPT_LINES && "…"}
      </p>
      {assembly && (
        <ul className="grid max-h-64 gap-2 overflow-y-auto border-y border-border py-2">
          {assembly.parts.map((part) => (
            <li
              key={part.taskId}
              className="flex min-w-0 items-center justify-between gap-2 text-meta"
            >
              <Truncated className="min-w-0">
                {family.find((entry) => entry.id === part.taskId)?.title ??
                  part.lastLanding?.partTitle ??
                  "Removed part"}
              </Truncated>
              <span className="shrink-0">{PART_STATE[part.state].label}</span>
            </li>
          ))}
        </ul>
      )}
      {showActivity && task.status === "working" && (
        <LiveLine text={task.activity} lastEventAt={task.activityAt} />
      )}
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-meta">
        <dt className="text-muted-foreground">Project</dt>
        <dd className="min-w-0">
          <Truncated>{project?.name ?? "—"}</Truncated>
        </dd>
        {task.branch && (
          <>
            <dt className="text-muted-foreground">Branch</dt>
            <dd className="min-w-0 font-mono text-mono">
              <Truncated>{task.branch}</Truncated>
            </dd>
          </>
        )}
        {gitLine && (
          <>
            <dt className="text-muted-foreground">Git</dt>
            <dd className="min-w-0">
              <Truncated>{gitLine}</Truncated>
            </dd>
          </>
        )}
        {task.usage && (
          <>
            <dt className="text-muted-foreground">Tokens</dt>
            <dd className="tabular-nums">{task.usage.totalTokens.toLocaleString()}</dd>
          </>
        )}
      </dl>
    </HoverCardContent>
  );
}
