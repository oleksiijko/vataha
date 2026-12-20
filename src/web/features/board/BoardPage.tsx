import type { Agent, Assembly, Project, Task, TaskStatus } from "@shared/contracts";
import { MoreHorizontal, Plus, Search, SquareKanban } from "lucide-react";
import { RadioGroup } from "radix-ui";
import type * as React from "react";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { Link, useNavigate } from "react-router";
import { openAddProject, openNewTask } from "@/app/dialog-store";
import { SHORTCUTS } from "@/app/nav";
import { useCurrentProject } from "@/lib/current-project";
import { useStateQuery } from "@/lib/data";
import { useFindShortcut } from "@/lib/find-shortcut";
import { useKeepFocus } from "@/lib/keep-focus";
import { useMediaQuery } from "@/lib/media";
import { Button } from "@/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/ui/dropdown-menu";
import { Hint } from "@/ui/help";
import { IconButton } from "@/ui/icon-button";
import { Input } from "@/ui/input";
import { Kbd } from "@/ui/kbd";
import { PageHeader } from "@/ui/layout";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/ui/select";
import { Skeleton } from "@/ui/skeleton";
import { EmptyState, ErrorState } from "@/ui/states";
import { StatusGlyph } from "@/ui/status";
import { BoardFloorSwitch, preferredBoardView } from "./BoardFloorSwitch";
import {
  BOARD_COLUMNS,
  type BoardFilter,
  boardColumns,
  canDropDone,
  isFiltering,
  matchesFilter,
  NO_FILTER,
} from "./board-model";
import { TaskCard } from "./TaskCard";
import { DeleteTaskDialog, runTaskCommand } from "./task-actions";

/** DESIGN.md, Board: below this width Done (and an empty To do) collapse to a rail. */
const WIDE_QUERY = "(min-width: 1280px)";

function subscribeWide(listener: () => void) {
  const query = window.matchMedia(WIDE_QUERY);
  query.addEventListener("change", listener);
  return () => query.removeEventListener("change", listener);
}
const useWide = () =>
  useSyncExternalStore(subscribeWide, () => window.matchMedia(WIDE_QUERY).matches);

const EMPTY_COLUMN: Record<TaskStatus, string> = {
  todo: "No tasks to start",
  working: "No agents working",
  needs_you: "Nothing needs your input",
  review: "Nothing ready for review",
  done: "No completed tasks",
};

const NEW_TASK_LABEL = (
  <>
    <Plus aria-hidden />
    New task{" "}
    <Kbd className="hidden border-primary-foreground/20 bg-transparent text-primary-foreground/70 md:inline-flex">
      {SHORTCUTS.newTask}
    </Kbd>
  </>
);

/** Board: the current project's tasks by status. */
export function BoardPage() {
  const navigate = useNavigate();
  const state = useStateQuery();
  const project = useCurrentProject();
  useEffect(() => {
    if (project && preferredBoardView(project.id) === "floor")
      navigate("/floor", { replace: true });
  }, [project, navigate]);
  const page = useRef<HTMLDivElement>(null);
  const restoreFocus = useKeepFocus(page);
  useFindShortcut(
    page,
    useCallback(() => {
      const input = page.current?.querySelector<HTMLInputElement>(
        'input[aria-label="Filter tasks"]',
      );
      input?.focus();
      input?.select();
    }, []),
  );
  // One element around every state, so the place kept for the keyboard survives them.
  const frame = (children: React.ReactNode) => (
    <div ref={page} className="contents">
      {children}
    </div>
  );

  if (state.isPending) {
    return frame(
      <>
        <PageHeader title={<BoardFloorSwitch view="board" />} />
        <BoardSkeleton />
      </>,
    );
  }
  if (state.isError) {
    return frame(
      <>
        <PageHeader title={<BoardFloorSwitch view="board" />} />
        <ErrorState
          title="Could not load the board"
          description="Vataha's core did not answer. It may still be starting."
          details={state.error.message}
          action={
            <Button variant="outline" onClick={() => void state.refetch()}>
              Try again
            </Button>
          }
        />
      </>,
    );
  }

  const { agents, projects, tasks } = state.data;
  const projectTasks = project
    ? tasks.filter((t) => t.projectId === project.id && t.archivedAt === null)
    : [];

  if (!project) {
    return frame(
      <>
        <PageHeader title={<BoardFloorSwitch view="board" />} />
        <EmptyState
          headline="Add a project first"
          description="A project is a folder on this computer where agents do their work."
          actions={[
            <Button key="add" size="lg" onClick={openAddProject}>
              Add project
            </Button>,
          ]}
        />
      </>,
    );
  }
  if (projectTasks.length === 0) {
    return frame(
      <>
        <PageHeader
          title={<BoardFloorSwitch view="board" />}
          action={<ProjectMenu projectId={project.id} />}
        />
        <EmptyState
          visual={<SquareKanban aria-hidden className="size-7 text-muted-foreground" />}
          headline="No tasks yet"
          description={`Describe the work for ${project.name} and choose or create an agent.`}
          actions={[
            <Button key="new" size="lg" onClick={() => openNewTask(project.id)}>
              {NEW_TASK_LABEL}
            </Button>,
          ]}
        />
      </>,
    );
  }

  return frame(
    <Board
      key={project.id}
      project={project}
      projects={projects}
      agents={agents}
      tasks={projectTasks}
      assemblies={state.data.assemblies}
      restoreFocus={restoreFocus}
    />,
  );
}

type BoardProps = {
  /** Puts focus back in the list when a dialog closes after its card went. */
  restoreFocus: () => boolean;
  project: Project;
  projects: readonly Project[];
  agents: readonly Agent[];
  tasks: readonly Task[];
  assemblies: readonly Assembly[];
};

function Board({ project, projects, agents, tasks, assemblies, restoreFocus }: BoardProps) {
  const [filter, setFilter] = useState<BoardFilter>(NO_FILTER);
  const [deleting, setDeleting] = useState<{ task: Task; card: HTMLElement | null } | null>(null);
  const [expanded, setExpanded] = useState<ReadonlySet<TaskStatus>>(new Set());
  const [dragged, setDragged] = useState<Task | null>(null);
  const moving = useRef(false);
  const dropProps = (status: TaskStatus) => ({
    onDragOver: (event: React.DragEvent<HTMLElement>) => {
      if (status === "done" && dragged && canDropDone(dragged) && !moving.current) {
        event.preventDefault();
        event.dataTransfer.dropEffect = "move";
      }
    },
    onDrop: (event: React.DragEvent<HTMLElement>) => {
      event.preventDefault();
      const shown = dragged;
      setDragged(null);
      if (status !== "done" || !shown || !canDropDone(shown) || moving.current) return;
      moving.current = true;
      void runTaskCommand(shown, "markDone").finally(() => {
        moving.current = false;
      });
    },
  });
  const wide = useWide();
  const phone = useMediaQuery("(max-width: 1023px)");
  const [selectedStatus, setMobileStatus] = useState<TaskStatus | null>(null);

  const columns = useMemo(() => boardColumns(tasks, filter), [tasks, filter]);
  const mobileStatus =
    selectedStatus ??
    (columns.get("needs_you")?.length
      ? "needs_you"
      : (BOARD_COLUMNS.find(({ status }) => columns.get(status)?.length)?.status ?? "todo"));
  const agentById = useMemo(() => new Map(agents.map((a) => [a.id, a])), [agents]);
  const projectById = useMemo(() => new Map(projects.map((p) => [p.id, p])), [projects]);
  // Only agents that have tasks here are worth filtering by.
  const filterAgents = useMemo(
    () => agents.filter((agent) => tasks.some((task) => task.agentId === agent.id)),
    [agents, tasks],
  );
  // A filter for an agent that no longer has tasks here would hide everything: drop it.
  if (filter.agentId !== null && !filterAgents.some((agent) => agent.id === filter.agentId)) {
    changeFilter({ ...filter, agentId: null });
  }
  const shown = [...columns.values()].reduce((sum, list) => sum + list.length, 0);
  const onDelete = useCallback(
    (task: Task, card: HTMLElement | null) => setDeleting({ task, card }),
    [],
  );

  const collapsed = (status: TaskStatus, count: number) =>
    !wide && !expanded.has(status) && (status === "done" || (status === "todo" && count === 0));
  const toggle = (status: TaskStatus) =>
    setExpanded((current) => {
      const next = new Set(current);
      if (!next.delete(status)) next.add(status);
      return next;
    });

  function changeFilter(value: BoardFilter) {
    setFilter(value);
    setMobileStatus(null);
  }

  return (
    <>
      <PageHeader
        title={<BoardFloorSwitch view="board" />}
        action={
          <>
            <ProjectMenu projectId={project.id} />
            <Button onClick={() => openNewTask(project.id)}>{NEW_TASK_LABEL}</Button>
          </>
        }
      />
      <div className="flex shrink-0 flex-wrap items-center gap-2 px-4 pt-4">
        <div className="relative min-w-0 flex-1 md:max-w-64">
          <Search
            aria-hidden
            className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 stroke-[1.5] text-muted-foreground"
          />
          <Input
            type="search"
            aria-label="Filter tasks"
            placeholder="Search tasks"
            className="h-8 pl-8"
            value={filter.text}
            onChange={(event) => changeFilter({ ...filter, text: event.target.value })}
            onKeyDown={(event) => {
              if (event.key === "Escape" && filter.text !== "") {
                event.stopPropagation();
                changeFilter({ ...filter, text: "" });
              }
            }}
          />
        </div>
        {(filterAgents.length > 1 || filter.agentId !== null) && (
          <Select
            value={filter.agentId ?? "all"}
            onValueChange={(value) =>
              changeFilter({ ...filter, agentId: value === "all" ? null : value })
            }
          >
            <SelectTrigger
              aria-label="Filter by agent"
              className="min-w-28 max-w-[45%] md:min-w-36 md:max-w-64"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All agents</SelectItem>
              {filterAgents.map((agent) => (
                <SelectItem key={agent.id} value={agent.id}>
                  {agent.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        )}
        {isFiltering(filter) && (
          <>
            <span className="text-meta text-muted-foreground" aria-live="polite">
              {shown === 0 ? "None match" : `${shown} of ${tasks.length}`}
            </span>
            <Button variant="ghost" size="sm" onClick={() => changeFilter(NO_FILTER)}>
              Clear
            </Button>
          </>
        )}
        <div className="ml-auto flex items-center gap-2 text-meta text-muted-foreground">
          {!isFiltering(filter) && (
            <span className="hidden sm:inline">
              {shown} {shown === 1 ? "task" : "tasks"}
            </span>
          )}
          <Hint label="About the board">
            Open a task to chat with its agent. Use the card menu to start or stop work. Needs you
            lists decisions and problems to resolve.
          </Hint>
        </div>
      </div>

      {phone && (
        <RadioGroup.Root
          aria-label="Task status"
          value={mobileStatus}
          onValueChange={(value) => {
            const column = BOARD_COLUMNS.find(({ status }) => status === value);
            if (column) setMobileStatus(column.status);
          }}
          className="mx-4 mt-3 flex shrink-0 flex-wrap gap-1"
        >
          {BOARD_COLUMNS.map(({ status, label }) => (
            <RadioGroup.Item
              key={status}
              value={status}
              className="cursor-pointer rounded-md border border-border px-2 py-1.5 text-meta text-muted-foreground hover:bg-accent data-[state=checked]:bg-primary data-[state=checked]:text-primary-foreground"
            >
              {label} {columns.get(status)?.length ?? 0}
            </RadioGroup.Item>
          ))}
        </RadioGroup.Root>
      )}
      {shown === 0 && (
        <EmptyState
          headline="No tasks match"
          description="Nothing on this board matches the filter."
          actions={[
            <Button key="clear" variant="outline" onClick={() => changeFilter(NO_FILTER)}>
              Clear the filter
            </Button>,
          ]}
        />
      )}
      {/* biome-ignore lint/a11y/noStaticElementInteractions: arrow keys move between the cards inside; each card is a link. */}
      <div
        hidden={shown === 0}
        className="flex min-h-0 flex-1 gap-3 p-4 pt-3"
        data-testid="board"
        onKeyDown={moveBetweenCards}
      >
        {BOARD_COLUMNS.map(({ status, label }) => {
          if (phone && status !== mobileStatus) return null;
          const list = columns.get(status) ?? [];
          if (!phone && collapsed(status, list.length)) {
            return (
              <button
                key={status}
                type="button"
                data-board-column={status}
                {...dropProps(status)}
                onClick={() => toggle(status)}
                aria-label={`Show ${label}, ${list.length} ${list.length === 1 ? "task" : "tasks"}`}
                className="flex w-12 shrink-0 cursor-pointer flex-col items-center gap-2 rounded-lg bg-surface-2 py-3 text-meta text-muted-foreground transition-colors hover:bg-accent"
              >
                <span className="font-medium tabular-nums">{list.length}</span>
                <span className="[writing-mode:vertical-rl]">{label}</span>
              </button>
            );
          }
          return (
            <section
              key={status}
              aria-label={label}
              data-board-column={status}
              {...dropProps(status)}
              className={`flex min-w-0 flex-1 flex-col rounded-lg px-2 ${status === "done" && dragged ? "bg-accent ring-1 ring-border" : "bg-surface-2"}`}
            >
              <h2 className="flex min-h-10 shrink-0 items-center gap-1.5 px-1 font-medium text-ui">
                <span aria-hidden>
                  <StatusGlyph status={status} size={14} />
                </span>
                {!phone && !wide && expanded.has(status) ? (
                  <button
                    type="button"
                    className="cursor-pointer rounded-sm hover:text-foreground"
                    onClick={() => toggle(status)}
                    aria-label={`Hide ${label}`}
                  >
                    {label}
                  </button>
                ) : (
                  label
                )}
                <span className="ml-auto rounded-md bg-accent px-1.5 text-meta text-muted-foreground tabular-nums">
                  {list.length}
                </span>
              </h2>
              {list.length === 0 && (
                <p className="border-t border-border px-1 py-3 text-meta text-muted-foreground">
                  {isFiltering(filter) ? "No matches here" : EMPTY_COLUMN[status]}
                </p>
              )}
              <ul className="-mx-1 flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto px-1 pt-1 pb-2">
                {list.map((task) => (
                  <li key={task.id} data-focus-row={task.id}>
                    <TaskCard
                      task={task}
                      agent={task.agentId ? (agentById.get(task.agentId) ?? null) : null}
                      project={projectById.get(task.projectId) ?? null}
                      onDelete={onDelete}
                      assembly={assemblies.find((entry) => entry.taskId === task.id)}
                      family={tasks}
                      onDragTask={setDragged}
                    />
                    {task.kind === "assembly" && (
                      <details
                        open
                        className="mt-1 rounded-lg border border-border bg-surface-2/50 px-2 py-1"
                      >
                        <summary className="cursor-pointer py-1 text-meta text-muted-foreground">
                          Parts
                        </summary>
                        <ul className="grid gap-2 pb-1">
                          {tasks
                            .filter(
                              (part) =>
                                part.parentTaskId === task.id &&
                                (!isFiltering(filter) ||
                                  matchesFilter(task, filter) ||
                                  matchesFilter(part, filter)),
                            )
                            .map((part) => (
                              <li key={part.id} data-focus-row={part.id}>
                                <TaskCard
                                  task={part}
                                  agent={
                                    part.agentId ? (agentById.get(part.agentId) ?? null) : null
                                  }
                                  project={projectById.get(part.projectId) ?? null}
                                  onDelete={onDelete}
                                  part={assemblies
                                    .find((entry) => entry.taskId === task.id)
                                    ?.parts.find((entry) => entry.taskId === part.id)}
                                />
                              </li>
                            ))}
                        </ul>
                      </details>
                    )}
                  </li>
                ))}
              </ul>
            </section>
          );
        })}
      </div>
      <DeleteTaskDialog
        task={deleting?.task ?? null}
        returnFocusTo={deleting?.card ?? null}
        onFocusLost={restoreFocus}
        onClose={() => setDeleting(null)}
      />
    </>
  );
}

/** The board's shape while the state loads: five columns of placeholder cards. */
function BoardSkeleton() {
  return (
    <div
      role="status"
      aria-label="Loading"
      className="flex min-h-0 flex-1 gap-3 p-4 pt-[3.75rem] max-md:overflow-x-hidden"
    >
      {BOARD_COLUMNS.map(({ status }, index) => (
        <div key={status} className="flex min-w-0 flex-1 flex-col gap-2 max-md:min-w-60">
          <Skeleton className="mx-1 my-2.5 h-3 w-16" />
          {Array.from({ length: 3 - (index % 2) }, (_, card) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: static placeholder cards
            <Skeleton key={card} className="h-[4.5rem] rounded-lg" />
          ))}
        </div>
      ))}
    </div>
  );
}

/** Arrow keys on a card: up/down within a column, left/right to the next column's card. */
function moveBetweenCards(event: React.KeyboardEvent<HTMLElement>) {
  const card = event.target;
  if (!(card instanceof HTMLElement) || !card.dataset.taskCard) return;
  if (event.altKey || event.metaKey || event.ctrlKey || event.shiftKey) return;
  const columns = [...event.currentTarget.querySelectorAll<HTMLElement>("[data-board-column]")]
    .map((column) =>
      [...column.querySelectorAll<HTMLElement>("[data-task-card]")].filter(
        (card) => !card.closest("details:not([open])") && card.getClientRects().length > 0,
      ),
    )
    .filter((cards) => cards.length > 0);
  const col = columns.findIndex((cards) => cards.includes(card));
  const row = columns[col]?.indexOf(card) ?? -1;
  if (col < 0 || row < 0) return;
  const target =
    event.key === "ArrowDown"
      ? columns[col]?.[row + 1]
      : event.key === "ArrowUp"
        ? columns[col]?.[row - 1]
        : event.key === "ArrowRight" || event.key === "ArrowLeft"
          ? (() => {
              const next = columns[col + (event.key === "ArrowRight" ? 1 : -1)];
              return next?.[Math.min(row, next.length - 1)];
            })()
          : undefined;
  if (!target) return;
  event.preventDefault();
  target.focus();
  target.scrollIntoView({ block: "nearest" });
}

function ProjectMenu({ projectId }: { projectId: string }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <IconButton label="Project menu">
          <MoreHorizontal />
        </IconButton>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuItem asChild>
          <Link to="/board/archived">Archived tasks</Link>
        </DropdownMenuItem>
        <DropdownMenuItem asChild>
          <Link to={`/projects/${projectId}`}>Project notes</Link>
        </DropdownMenuItem>
        <DropdownMenuItem asChild>
          <Link to={`/projects/${projectId}?view=settings`}>Project settings</Link>
        </DropdownMenuItem>
        <DropdownMenuItem asChild>
          <Link to={`/projects/${projectId}?view=rules`}>Rules and limits</Link>
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
