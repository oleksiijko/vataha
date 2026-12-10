import type { Agent, Project, Task } from "@shared/contracts";
import { Archive, CircleCheck, ExternalLink, Play, RotateCcw, Square, Trash2 } from "lucide-react";
import type * as React from "react";
import { memo, useRef } from "react";
import { Link, useNavigate } from "react-router";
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
import { HoverCard, HoverCardContent, HoverCardTrigger } from "@/ui/hover-card";
import { AgentAvatar } from "@/ui/identity";
import { LiveLine, needsYouEdge, StatusGlyph, statusLabel } from "@/ui/status";
import { taskActions } from "./board-model";
import { runTaskCommand } from "./task-actions";

type TaskCardProps = {
  task: Task;
  agent: Agent | null;
  project: Project | null;
  /** Asks to delete; the board owns the confirmation. */
  onDelete: (task: Task, card: HTMLElement | null) => void;
};

/** Keys that open the card's menu from the keyboard (the Menu key opens it natively). */
const isMenuKey = (event: React.KeyboardEvent) =>
  (event.key === "F10" && event.shiftKey) || event.key === ".";

/**
 * A task on the board. It carries no buttons: click opens it, hovering shows the facts,
 * and the right-click menu (or Shift+F10 / "." on a focused card) holds the actions.
 */
export const TaskCard = memo(function TaskCard({ task, agent, project, onDelete }: TaskCardProps) {
  const ref = useRef<HTMLAnchorElement>(null);
  const navigate = useNavigate();
  const actions = taskActions(task);
  const needsYou = task.status === "needs_you";

  const openMenu = () => {
    const card = ref.current;
    if (!card) return;
    const box = card.getBoundingClientRect();
    card.dispatchEvent(
      new MouseEvent("contextmenu", {
        bubbles: true,
        cancelable: true,
        clientX: box.left + 12,
        clientY: box.bottom - 4,
      }),
    );
  };

  const onKeyDown = (event: React.KeyboardEvent<HTMLAnchorElement>) => {
    if (event.altKey || event.metaKey || event.ctrlKey) return;
    if (isMenuKey(event)) {
      event.preventDefault();
      openMenu();
    } else if (event.key === "Delete" || event.key === "Backspace") {
      event.preventDefault();
      onDelete(task, ref.current);
    }
  };

  return (
    <ContextMenu>
      <HoverCard>
        <ContextMenuTrigger asChild>
          <HoverCardTrigger asChild>
            <Link
              ref={ref}
              to={`/tasks/${task.id}`}
              data-task-card={task.id}
              data-testid="task-card"
              aria-keyshortcuts="Shift+F10 Delete"
              onKeyDown={onKeyDown}
              className={cn(
                "relative flex flex-col gap-2 rounded-lg border border-border bg-surface p-3 text-left transition-colors hover:bg-accent/60 data-[state=open]:bg-accent/60",
                needsYou && needsYouEdge,
              )}
            >
              <span className="flex min-w-0 items-start gap-2">
                <StatusGlyph status={task.status} attention={task.attention} className="mt-0.5" />
                <span className="line-clamp-2 min-w-0 font-medium text-ui break-words">
                  {task.title}
                </span>
              </span>
              <CardMeta task={task} agent={agent} />
              {needsYou && task.attention?.detail && (
                <span className="line-clamp-2 text-meta text-muted-foreground break-words">
                  {task.attention.detail}
                </span>
              )}
            </Link>
          </HoverCardTrigger>
        </ContextMenuTrigger>
        <TaskHoverCard task={task} project={project} />
      </HoverCard>
      <ContextMenuContent
        className="w-52"
        onCloseAutoFocus={(event) => {
          // Back to the card, so the keyboard user keeps their place.
          event.preventDefault();
          ref.current?.focus({ preventScroll: true });
        }}
      >
        <ContextMenuItem onSelect={() => navigate(`/tasks/${task.id}`)}>
          <ExternalLink />
          Open
          <ContextMenuShortcut>↵</ContextMenuShortcut>
        </ContextMenuItem>
        {actions.run && (
          <ContextMenuItem
            disabled={actions.run.disabledReason !== undefined}
            onSelect={() => {
              if (actions.run) void runTaskCommand(task, actions.run.kind);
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
        {actions.run?.disabledReason && (
          <p className="px-2 pb-1 text-meta text-muted-foreground">{actions.run.disabledReason}</p>
        )}
        {actions.markDone && (
          <>
            <ContextMenuItem
              disabled={actions.markDone.disabledReason !== undefined}
              onSelect={() => void runTaskCommand(task, "markDone")}
            >
              <CircleCheck />
              Mark done
            </ContextMenuItem>
            {actions.markDone.disabledReason && (
              <p className="px-2 pb-1 text-meta text-muted-foreground">
                {actions.markDone.disabledReason}
              </p>
            )}
          </>
        )}
        <ContextMenuSeparator />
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
  );
});

/** Line 2: the live line while working, otherwise who, what is notable, and when. */
function CardMeta({ task, agent }: { task: Task; agent: Agent | null }) {
  const now = useNow(30_000);
  if (task.status === "working") {
    return <LiveLine text={task.activity} lastEventAt={task.updatedAt} className="block" />;
  }
  const chip =
    task.status === "needs_you" ? (
      <Badge variant="warning">{statusLabel(task.status, task.attention)}</Badge>
    ) : task.status === "review" && task.checks?.status === "failed" ? (
      <Badge variant="danger">Checks failed</Badge>
    ) : null;
  return (
    <span className="flex min-w-0 items-center gap-1.5 text-meta text-muted-foreground">
      {agent ? (
        <>
          <AgentAvatar name={agent.name} color={agent.color} size="sm" />
          <span className="min-w-0 truncate">{agent.name}</span>
        </>
      ) : (
        <span className="min-w-0 truncate">No agent</span>
      )}
      {chip}
      <span className="ml-auto shrink-0 tabular-nums">{relativeTime(task.updatedAt, now)}</span>
    </span>
  );
}

const PROMPT_LINES = 4;

function TaskHoverCard({ task, project }: { task: Task; project: Project | null }) {
  const lines = task.prompt.split("\n").filter((line) => line.trim() !== "");
  const shown = lines.slice(0, PROMPT_LINES).join("\n");
  return (
    <HoverCardContent side="right" align="start" className="grid w-72 gap-2 text-ui">
      <p className="line-clamp-4 whitespace-pre-line break-words">
        {shown}
        {lines.length > PROMPT_LINES && "…"}
      </p>
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-meta">
        <dt className="text-muted-foreground">Project</dt>
        <dd className="min-w-0 truncate">{project?.name ?? "—"}</dd>
        <dt className="text-muted-foreground">Branch</dt>
        {task.branch ? (
          <dd className="min-w-0 truncate font-mono text-mono">{task.branch}</dd>
        ) : (
          <dd className="min-w-0 truncate">
            {task.isolation === "none" ? "Works in the project folder" : "Made when it starts"}
          </dd>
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
