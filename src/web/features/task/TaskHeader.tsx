import type { Agent, Project, Task } from "@shared/contracts";
import {
  ArchiveIcon,
  ArrowLeftIcon,
  CopyIcon,
  EllipsisIcon,
  PanelRightIcon,
  PlayIcon,
  SearchIcon,
  SquareIcon,
  Trash2Icon,
} from "lucide-react";
import { type ReactNode, type RefObject, useRef, useState } from "react";
import { useNavigate } from "react-router";
import { toast } from "sonner";
import { MOD, SHORTCUTS } from "@/app/nav";
import { CreateAssemblyDialog } from "@/features/assembly/CreateAssemblyDialog";
import { cn } from "@/lib/utils";
import { Button } from "@/ui/button";
import { copyText } from "@/ui/copy-button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/ui/dropdown-menu";
import { IconButton } from "@/ui/icon-button";
import { Input } from "@/ui/input";
import { Truncated } from "@/ui/layout";
import { StatusGlyph } from "@/ui/status";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/ui/tooltip";
import type { TaskActions } from "./actions";
import { TaskLaunchButton } from "./TaskLaunchDetails";
import type { ForwardAction } from "./transcript";

export const STOP_SHORTCUT = SHORTCUTS.stop;
export const INSPECTOR_SHORTCUT = SHORTCUTS.inspector;

type TaskHeaderProps = {
  task: Task;
  agent: Agent | null;
  project: Project | null;
  forward: ForwardAction | null;
  actions: TaskActions;
  inspectorOpen: boolean;
  onToggleInspector: () => void;
  primaryAction?: ReactNode;
  menuItems?: ReactNode;
  menuTriggerRef?: RefObject<HTMLButtonElement | null>;
  showInspector?: boolean;
  onBack?: () => void;
  onSearch?: () => void;
};

/** Back, the title (click to rename), what state the task is in, its one action, a menu. */
export function TaskHeader({
  task,
  agent,
  forward,
  actions,
  inspectorOpen,
  onToggleInspector,
  primaryAction,
  menuItems,
  menuTriggerRef,
  showInspector = true,
  onBack,
  onSearch,
}: TaskHeaderProps) {
  const navigate = useNavigate();
  const findAfterMenu = useRef(false);
  const detailsAfterMenu = useRef(false);
  const archived = task.archivedAt !== null;
  const [splitting, setSplitting] = useState(false);
  const ownMenuTrigger = useRef<HTMLButtonElement>(null);
  const moreButton = menuTriggerRef ?? ownMenuTrigger;
  const canStop = task.status === "needs_you" && !archived && hasRunningTurn(task);

  return (
    <header className="flex shrink-0 flex-wrap items-center gap-2 border-b border-border px-3 py-2 md:min-h-16 md:flex-nowrap md:px-4 md:py-1.5">
      <IconButton
        label="Back"
        onClick={() => {
          if (onBack) {
            onBack();
            return;
          }
          // Opened from a link or a fresh tab there is no page to go back to.
          const index: unknown = window.history.state?.idx;
          if (typeof index === "number" && index > 0) navigate(-1);
          else navigate("/board");
        }}
      >
        <ArrowLeftIcon />
      </IconButton>
      <div className="flex min-w-0 flex-1 flex-col max-md:order-first max-md:w-full max-md:flex-none">
        <Title task={task} actions={actions} />
        <div className="flex min-w-0 items-center gap-1.5 text-meta text-muted-foreground">
          <StatusGlyph status={task.status} attention={task.attention} size={14} withLabel />
          {archived && <span className="shrink-0">· Archived</span>}
          <div className="min-w-0 flex-1">
            <TaskLaunchButton task={task} agent={agent} />
          </div>
        </div>
      </div>

      {task.issueUrl && (
        <Button variant="ghost" asChild>
          <a href={task.issueUrl} target="_blank" rel="noreferrer">
            View issue
          </a>
        </Button>
      )}
      {primaryAction ?? (forward && <ForwardButton forward={forward} actions={actions} />)}

      <DropdownMenu>
        <Tooltip>
          <TooltipTrigger asChild>
            <DropdownMenuTrigger asChild>
              <Button ref={moreButton} variant="ghost" size="icon" aria-label="More actions">
                <EllipsisIcon className="text-muted-foreground" />
              </Button>
            </DropdownMenuTrigger>
          </TooltipTrigger>
          <TooltipContent>More actions</TooltipContent>
        </Tooltip>
        <DropdownMenuContent
          align="end"
          onCloseAutoFocus={(event) => {
            if (detailsAfterMenu.current) {
              event.preventDefault();
              detailsAfterMenu.current = false;
              moreButton.current?.focus();
              onToggleInspector();
              return;
            }
            if (!findAfterMenu.current) return;
            event.preventDefault();
            findAfterMenu.current = false;
            onSearch?.();
          }}
        >
          {showInspector && (
            <DropdownMenuItem
              className="md:hidden"
              onSelect={() => {
                detailsAfterMenu.current = true;
              }}
            >
              <PanelRightIcon />
              {inspectorOpen ? "Hide details" : "Show details"}
            </DropdownMenuItem>
          )}
          {menuItems}
          {!archived && task.kind === "single" && (
            <DropdownMenuItem onSelect={() => setSplitting(true)}>
              Split into parts…
            </DropdownMenuItem>
          )}
          {onSearch && (
            <DropdownMenuItem
              onSelect={() => {
                findAfterMenu.current = true;
              }}
            >
              <SearchIcon />
              Find in conversation{" "}
              <span className="ml-auto text-meta text-muted-foreground">{MOD}F</span>
            </DropdownMenuItem>
          )}
          {canStop && (
            <DropdownMenuItem onSelect={() => void actions.stop()}>
              <SquareIcon />
              Stop the agent
            </DropdownMenuItem>
          )}
          <DropdownMenuItem
            disabled={task.branch === null}
            onSelect={() => {
              if (!task.branch) return;
              void copyText(task.branch).then((ok) => ok && toast("Branch name copied"));
            }}
          >
            <CopyIcon />
            {task.branch ? "Copy branch name" : "Copy branch name (no branch yet)"}
          </DropdownMenuItem>
          {!archived && (
            <DropdownMenuItem onSelect={() => void actions.archive()}>
              <ArchiveIcon />
              {task.status === "working" ? "Stop and archive" : "Archive"}
            </DropdownMenuItem>
          )}
          <DropdownMenuSeparator />
          <DropdownMenuItem
            variant="destructive"
            onSelect={() => actions.setDeleteState({ step: "confirm" })}
          >
            <Trash2Icon />
            Delete…
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>

      {showInspector && (
        <IconButton
          label={inspectorOpen ? "Hide details" : "Show details"}
          shortcut={INSPECTOR_SHORTCUT}
          aria-pressed={inspectorOpen}
          onClick={onToggleInspector}
          className={cn(
            "hidden w-auto px-2 md:inline-flex",
            inspectorOpen && "bg-accent text-foreground",
          )}
        >
          <PanelRightIcon /> Details
        </IconButton>
      )}

      <DeleteDialog task={task} actions={actions} />
      {task.kind === "single" && (
        <CreateAssemblyDialog
          sourceTask={task}
          open={splitting}
          onOpenChange={setSplitting}
          onCloseAutoFocus={(event) => {
            // The menu item that opened the dialog has gone; return to its trigger.
            if (!moreButton.current) return;
            event.preventDefault();
            moreButton.current.focus();
          }}
        />
      )}
    </header>
  );
}

/** A turn can still be running while the agent waits for an answer. */
const hasRunningTurn = (task: Task) =>
  task.attention?.kind === "permission" || task.attention?.kind === "question";

const FORWARD_ICON = {
  start: PlayIcon,
  stop: SquareIcon,
  continue: PlayIcon,
  "resume-room": PlayIcon,
  done: undefined,
} as const;

function ForwardButton({ forward, actions }: { forward: ForwardAction; actions: TaskActions }) {
  const busy = actions.busy === forward.action;
  const run = {
    start: actions.start,
    stop: actions.stop,
    continue: actions.resume,
    "resume-room": actions.resumeRoom,
    done: actions.markDone,
  }[forward.action];
  const Icon = FORWARD_ICON[forward.action];
  const button = (
    <Button
      variant={forward.action === "stop" ? "outline" : "default"}
      aria-disabled={forward.disabledReason !== undefined || busy || undefined}
      aria-busy={busy || undefined}
      className="max-md:ml-auto aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
      onClick={() => {
        if (forward.disabledReason || busy) return;
        void run();
      }}
    >
      {Icon && <Icon className={forward.action === "stop" ? "fill-current" : undefined} />}
      {busy ? BUSY_LABEL[forward.action] : forward.label}
    </Button>
  );
  if (!forward.disabledReason && forward.action !== "stop") return button;
  return (
    <Tooltip>
      <TooltipTrigger asChild>{button}</TooltipTrigger>
      <TooltipContent>
        {forward.disabledReason ?? `Stop the agent · ${STOP_SHORTCUT}`}
      </TooltipContent>
    </Tooltip>
  );
}

const BUSY_LABEL: Record<ForwardAction["action"], string> = {
  start: "Starting…",
  stop: "Stopping…",
  continue: "Continuing…",
  "resume-room": "Resuming…",
  done: "Marking done…",
};

/** The title as a button; clicking turns it into a field. Enter saves, Escape cancels. */
function Title({ task, actions }: { task: Task; actions: TaskActions }) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(task.title);
  const archived = task.archivedAt !== null;

  if (editing) {
    const save = async () => {
      const title = draft.trim();
      setEditing(false);
      if (title === "" || title === task.title) return;
      await actions.rename(title);
    };
    return (
      <Input
        autoFocus
        aria-label="Task title"
        value={draft}
        maxLength={200}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={() => void save()}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            void save();
          } else if (event.key === "Escape") {
            event.preventDefault();
            setEditing(false);
          }
        }}
        className="h-7 text-title-sm"
      />
    );
  }

  return (
    <h1 className="min-w-0 text-title-sm md:truncate">
      {archived ? (
        <Truncated className="max-md:line-clamp-2 max-md:whitespace-normal [overflow-wrap:anywhere]">
          {task.title}
        </Truncated>
      ) : (
        <button
          type="button"
          aria-label={`${task.title} — click to rename`}
          className="max-w-full cursor-text rounded-sm text-left hover:bg-accent"
          onClick={() => {
            setDraft(task.title);
            setEditing(true);
          }}
        >
          <Truncated className="max-md:line-clamp-2 max-md:whitespace-normal max-md:[overflow-wrap:anywhere]">
            {task.title}
          </Truncated>
        </button>
      )}
    </h1>
  );
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** Delete asks once; a refusal for unsaved work says what would be lost and asks again. */
function DeleteDialog({ task, actions }: { task: Task; actions: TaskActions }) {
  const state = actions.deleteState;
  const busy = actions.busy === "delete";
  const work = state?.step === "refused" ? state.work : null;
  return (
    <Dialog open={state !== null} onOpenChange={(open) => !open && actions.setDeleteState(null)}>
      <DialogContent>
        {work ? (
          <>
            <DialogHeader>
              <DialogTitle>Deleting would lose work</DialogTitle>
              <DialogDescription>
                {[
                  work.unmergedCommits.length > 0 &&
                    `${plural(work.unmergedCommits.length, "commit", "commits")} not on any other branch`,
                  work.uncommittedFiles.length > 0 &&
                    `${plural(work.uncommittedFiles.length, "file", "files")} not committed`,
                ]
                  .filter(Boolean)
                  .join(" and ")}
                . They exist only in this task's workspace.
              </DialogDescription>
            </DialogHeader>
            <ul className="max-h-48 overflow-y-auto rounded-md border border-border p-2 font-mono text-mono">
              {work.unmergedCommits.map((commit) => (
                <li key={commit.sha}>
                  <Truncated>
                    <span className="text-muted-foreground">{commit.sha.slice(0, 7)}</span>{" "}
                    {commit.subject}
                  </Truncated>
                </li>
              ))}
              {work.uncommittedFiles.map((file) => (
                <li key={file}>
                  <Truncated>
                    <span className="text-muted-foreground">changed</span> {file}
                  </Truncated>
                </li>
              ))}
            </ul>
            <DialogFooter>
              <Button size="lg" variant="outline" onClick={() => actions.setDeleteState(null)}>
                Keep the task
              </Button>
              <Button
                size="lg"
                variant="destructive"
                disabled={busy}
                onClick={() => void actions.remove(true)}
              >
                {busy ? "Deleting…" : "Delete anyway"}
              </Button>
            </DialogFooter>
          </>
        ) : (
          <>
            <DialogHeader>
              <DialogTitle>Delete this task?</DialogTitle>
              <DialogDescription>
                “{task.title}” and its chat are removed. Work that is not saved anywhere else is
                never deleted without asking again.
              </DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <Button size="lg" variant="outline" onClick={() => actions.setDeleteState(null)}>
                Cancel
              </Button>
              <Button
                size="lg"
                variant="destructive"
                disabled={busy}
                onClick={() => void actions.remove(false)}
              >
                {busy ? "Deleting…" : "Delete"}
              </Button>
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
