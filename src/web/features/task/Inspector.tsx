import type { Agent, ChangedFile, Engine, Item, Project, Task } from "@shared/contracts";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { CheckIcon, ChevronRightIcon, CircleAlertIcon, RefreshCwIcon } from "lucide-react";
import {
  type ReactNode,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { Link, useSearchParams } from "react-router";
import { api } from "@/lib/api";
import { useRoom } from "@/lib/data";
import { describeFailure } from "@/lib/failure";
import { subscribe } from "@/lib/live";
import { relativeTime, useNow } from "@/lib/time";
import { cn } from "@/lib/utils";
import { Badge } from "@/ui/badge";
import { Button } from "@/ui/button";
import { CopyButton } from "@/ui/copy-button";
import { IconButton } from "@/ui/icon-button";
import { EngineGlyph } from "@/ui/identity";
import { PropertyRow, Truncated } from "@/ui/layout";
import { Skeleton } from "@/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/ui/tabs";
import type { TaskActions } from "./actions";
import { senderName } from "./blocks";
import { DiffView } from "./DiffView";
import { parseFileDiff, splitDiffByFile } from "./diff";
import { GitSection } from "./GitSection";
import { type CheckRound, checkRounds, checksCouldNotRun } from "./transcript";

export type InspectorTab = "changes" | "checks" | "details" | "room";

/** True while the media query matches; follows changes. */
export function useMediaQuery(query: string): boolean {
  return useSyncExternalStore(
    (listener) => {
      const list = window.matchMedia(query);
      list.addEventListener("change", listener);
      return () => list.removeEventListener("change", listener);
    },
    () => window.matchMedia(query).matches,
    () => false,
  );
}

type InspectorProps = {
  task: Task;
  agent: Agent | null;
  engine: Engine | null;
  project: Project | null;
  items: Item[];
  /** Older items exist that are not loaded, so the check list may be incomplete. */
  partial: boolean;
  tab: InspectorTab;
  onTabChange: (tab: InspectorTab) => void;
  /** The page's task actions; the Git section's Mark done is the header's. */
  actions: TaskActions;
  /** The page owns the pull request dialog, so it outlives the inspector's layout changes. */
  onOpenPullRequest: (from: HTMLElement) => void;
};

/** Changes, Checks, Details and Room for one task. */
export function Inspector({
  task,
  agent,
  engine,
  project,
  items,
  partial,
  tab,
  onTabChange,
  actions,
  onOpenPullRequest,
}: InspectorProps) {
  return (
    <Tabs
      value={tab}
      onValueChange={(value) => onTabChange(value as InspectorTab)}
      className="flex min-h-0 flex-1 flex-col"
    >
      <TabsList aria-label="Task details" className="shrink-0 px-4">
        <TabsTrigger value="changes">Changes</TabsTrigger>
        <TabsTrigger value="checks">Checks</TabsTrigger>
        <TabsTrigger value="details">Details</TabsTrigger>
        {task.roomId && <TabsTrigger value="room">Room</TabsTrigger>}
      </TabsList>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <TabsContent value="changes" className="flex flex-col gap-4 p-4">
          {task.branch && (
            <GitSection task={task} actions={actions} onOpenPullRequest={onOpenPullRequest} />
          )}
          <ChangesTab task={task} />
        </TabsContent>
        <TabsContent value="checks" className="p-4">
          <ChecksTab task={task} project={project} items={items} partial={partial} />
        </TabsContent>
        <TabsContent value="details" className="p-4">
          <DetailsTab task={task} agent={agent} engine={engine} project={project} />
        </TabsContent>
        {task.roomId && (
          <TabsContent value="room" className="p-4">
            <RoomTab roomId={task.roomId} />
          </TabsContent>
        )}
      </div>
    </Tabs>
  );
}

// ─── Changes ─────────────────────────────────────────────────────────────────────────────

const STATUS_LETTER: Record<ChangedFile["status"], { letter: string; word: string; tone: string }> =
  {
    added: { letter: "A", word: "Added", tone: "text-success-foreground" },
    modified: { letter: "M", word: "Modified", tone: "text-info-foreground" },
    deleted: { letter: "D", word: "Deleted", tone: "text-danger-foreground" },
    renamed: { letter: "R", word: "Renamed", tone: "text-muted-foreground" },
  };

export function ChangesTab({ task }: { task: Task }) {
  const [params] = useSearchParams();
  const requestedFile = params.get("file");
  const queryClient = useQueryClient();
  const query = useQuery({
    queryKey: ["task", task.id, "changes"],
    queryFn: ({ signal }) => api.tasks.changes(task.id, signal),
    // The agent edits files while it works; between turns nothing moves.
    refetchInterval: task.status === "working" ? 10_000 : false,
  });
  // A new status (a turn ended, a check ran) is when the files settle: read them again.
  // biome-ignore lint/correctness/useExhaustiveDependencies: the status is the trigger
  useEffect(() => {
    void queryClient.invalidateQueries({ queryKey: ["task", task.id, "changes"] });
  }, [task.status, task.id, queryClient]);

  const sections = useMemo(
    () =>
      query.data ? splitDiffByFile(query.data.diff, query.data.files) : new Map<string, string>(),
    [query.data],
  );

  if (query.isLoading) {
    return (
      <div role="status" aria-label="Loading the changes" className="flex flex-col gap-2">
        <Skeleton className="h-4 w-3/4" />
        <Skeleton className="h-4 w-1/2" />
        <Skeleton className="h-4 w-2/3" />
      </div>
    );
  }
  if (query.error) {
    return (
      <TabMessage
        tone="danger"
        title="The changes could not be read"
        detail={describeFailure(query.error).message}
        action={
          <Button variant="outline" size="sm" onClick={() => void query.refetch()}>
            Try again
          </Button>
        }
      />
    );
  }
  const changes = query.data;
  if (!changes) return null;
  if (!changes.comparable) {
    return (
      <TabMessage
        title="Nothing to compare"
        detail={
          task.isolation === "none"
            ? "This task works in the project folder itself, without a branch of its own."
            : "The project is not a git repository."
        }
      />
    );
  }
  if (changes.files.length === 0) {
    return (
      <TabMessage
        title={task.status === "todo" ? "No changes yet" : "No changes"}
        detail={
          task.status === "todo" ? "Changes show here once the agent edits files." : undefined
        }
      />
    );
  }
  const added = changes.files.reduce((sum, f) => sum + f.added, 0);
  const removed = changes.files.reduce((sum, f) => sum + f.removed, 0);
  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center gap-2 text-ui">
        <span>
          {changes.files.length} {changes.files.length === 1 ? "file" : "files"}
        </span>
        <span className="font-mono text-meta">
          <span className="text-success-foreground">+{added}</span>{" "}
          <span className="text-danger-foreground">−{removed}</span>
        </span>
        <IconButton
          label="Read the changes again"
          size="icon-sm"
          className="ml-auto"
          disabledReason={query.isFetching ? "Reading…" : undefined}
          onClick={() => void query.refetch()}
        >
          <RefreshCwIcon />
        </IconButton>
      </div>
      <ul className="flex flex-col gap-1">
        {changes.files.map((file) => (
          <li key={file.path}>
            <FileRow
              file={file}
              section={sections.get(file.path) ?? null}
              initiallyOpen={file.path === requestedFile}
            />
          </li>
        ))}
      </ul>
    </div>
  );
}

function FileRow({
  file,
  section,
  initiallyOpen,
}: {
  file: ChangedFile;
  section: string | null;
  initiallyOpen: boolean;
}) {
  const [open, setOpen] = useState(initiallyOpen);
  const row = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (initiallyOpen) row.current?.scrollIntoView({ block: "nearest" });
  }, [initiallyOpen]);
  const id = useId();
  const rows = useMemo(() => (open && section ? parseFileDiff(section) : []), [open, section]);
  const status = STATUS_LETTER[file.status];
  const slash = file.path.lastIndexOf("/");
  return (
    <div ref={row} className="overflow-hidden rounded-md border border-border">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen((v) => !v)}
        title={file.oldPath ? `${file.oldPath} → ${file.path}` : undefined}
        className="flex h-8 w-full min-w-0 items-center gap-2 px-2 text-left text-ui hover:bg-accent"
      >
        <ChevronRightIcon
          aria-hidden
          className={cn(
            "size-4 shrink-0 text-muted-foreground transition-transform",
            open && "rotate-90",
          )}
        />
        <span aria-hidden className={cn("w-3 shrink-0 font-mono text-meta", status.tone)}>
          {status.letter}
        </span>
        <span className="sr-only">{status.word}:</span>
        <Truncated className="min-w-0">
          {slash >= 0 && (
            <span className="text-muted-foreground">{file.path.slice(0, slash + 1)}</span>
          )}
          {file.path.slice(slash + 1)}
        </Truncated>
        <span className="ml-auto shrink-0 font-mono text-meta">
          {file.binary ? (
            <span className="text-muted-foreground">binary</span>
          ) : (
            <>
              <span className="text-success-foreground">+{file.added}</span>{" "}
              <span className="text-danger-foreground">−{file.removed}</span>
            </>
          )}
        </span>
      </button>
      {open && (
        <div id={id} className="border-t border-border">
          {file.binary ? (
            <p className="p-3 text-meta text-muted-foreground">
              A binary file; its contents are not shown.
            </p>
          ) : rows.length === 0 ? (
            <p className="p-3 text-meta text-muted-foreground">
              {file.status === "renamed" ? "Renamed without changes." : "No line changes to show."}
            </p>
          ) : (
            <DiffView
              rows={rows}
              label={`Changes to ${file.path}`}
              className="max-h-[60vh] overflow-y-auto"
            />
          )}
        </div>
      )}
    </div>
  );
}

// ─── Checks ──────────────────────────────────────────────────────────────────────────────

const ROUND_RESULT: Record<
  CheckRound["result"],
  { label: string; variant: "success" | "danger" | "warning" }
> = {
  passed: { label: "Passed", variant: "success" },
  failed: { label: "Failed", variant: "danger" },
  timed_out: { label: "Ran too long", variant: "warning" },
  could_not_run: { label: "Could not run", variant: "danger" },
};

function ChecksTab({
  task,
  project,
  items,
  partial,
}: {
  task: Task;
  project: Project | null;
  items: Item[];
  partial: boolean;
}) {
  const now = useNow();
  const rounds = useMemo(() => checkRounds(items), [items]);
  const couldNotRun = checksCouldNotRun(task);
  const settings = project ? `/settings?section=projects&project=${project.id}` : "/settings";

  if (!project?.checkCommand && rounds.length === 0) {
    return (
      <TabMessage
        title="No check command"
        detail="A check command runs after each turn and sends failures back to the agent."
        action={
          <Button variant="outline" size="sm" asChild>
            <Link to={settings}>Add a check command</Link>
          </Button>
        }
      />
    );
  }

  return (
    <div className="flex flex-col gap-4">
      {couldNotRun !== null && (
        <div
          role="alert"
          className="flex flex-col gap-1 rounded-lg bg-danger-tint p-3"
          data-testid="checks-could-not-run"
        >
          <p className="flex items-center gap-1.5 text-ui font-medium text-danger-foreground">
            <CircleAlertIcon aria-hidden className="size-4" />
            Checks could not run
          </p>
          <p className="text-ui whitespace-pre-wrap">{couldNotRun}</p>
          <p className="text-meta text-muted-foreground">
            Fix the command or what it needs, then continue the task.{" "}
            <Link to={settings} className="underline underline-offset-2">
              Project settings
            </Link>
          </p>
        </div>
      )}
      {task.checks && (
        <div className="flex items-center gap-2 text-ui">
          {task.checks.status === "passed" ? (
            <CheckIcon aria-hidden className="size-4 text-success" />
          ) : (
            <CircleAlertIcon aria-hidden className="size-4 text-danger" />
          )}
          <span>
            {task.checks.status === "passed" ? "Checks passed" : "Checks failed"}
            {task.checks.rounds > 0 &&
              ` after ${task.checks.rounds} fix ${task.checks.rounds === 1 ? "round" : "rounds"}`}
          </span>
        </div>
      )}
      {project?.checkCommand && (
        <PropertyRow label="Command">
          <code className="min-w-0 font-mono text-mono">
            <Truncated>{project.checkCommand}</Truncated>
          </code>
        </PropertyRow>
      )}
      {rounds.length === 0 ? (
        <p className="text-ui text-muted-foreground">
          {partial ? "No check ran in the loaded part of the chat." : "The check has not run yet."}
        </p>
      ) : (
        <ol className="flex flex-col gap-3">
          {rounds.map((round, index) => {
            const result = ROUND_RESULT[round.result];
            return (
              <li
                key={round.itemId}
                className="flex flex-col gap-1.5 rounded-md border border-border p-3"
              >
                <div className="flex items-center gap-2 text-ui">
                  <span className="font-medium">Run {index + 1}</span>
                  <Badge variant={result.variant}>{result.label}</Badge>
                  {round.exitCode && (
                    <span className="text-meta text-muted-foreground">exit {round.exitCode}</span>
                  )}
                  <span className="ml-auto text-meta text-muted-foreground">
                    {relativeTime(round.at, now)}
                  </span>
                </div>
                {round.command && (
                  <code className="min-w-0 font-mono text-mono text-muted-foreground">
                    <Truncated>{round.command}</Truncated>
                  </code>
                )}
                {round.output !== "" && (
                  <pre className="max-h-56 overflow-auto rounded-md bg-surface-2 p-2 font-mono text-mono whitespace-pre-wrap">
                    {round.output}
                  </pre>
                )}
                {round.sentToAgent && (
                  <p className="text-meta text-muted-foreground">Sent to the agent to fix.</p>
                )}
              </li>
            );
          })}
        </ol>
      )}
      {partial && rounds.length > 0 && (
        <p className="text-meta text-muted-foreground">
          Earlier runs are in older messages of the chat.
        </p>
      )}
    </div>
  );
}

// ─── Details ─────────────────────────────────────────────────────────────────────────────

const formatTokens = (n: number) => n.toLocaleString();

function DetailsTab({
  task,
  agent,
  engine,
  project,
}: {
  task: Task;
  agent: Agent | null;
  engine: Engine | null;
  project: Project | null;
}) {
  const now = useNow();
  const model = engine?.models.find((m) => m.id === agent?.model);
  const mode = engine?.modes.find((m) => m.id === agent?.engineMode);
  return (
    <div className="flex flex-col">
      <PropertyRow label="Agent">
        {agent ? (
          <Link
            to={`/agents?agent=${agent.id}`}
            className="min-w-0 underline-offset-2 hover:underline"
          >
            <Truncated>{agent.name}</Truncated>
          </Link>
        ) : (
          <span className="text-muted-foreground">None</span>
        )}
      </PropertyRow>
      <PropertyRow label="Engine">
        {agent ? (
          <>
            <EngineGlyph engineId={agent.engineId} size="sm" />
            <Truncated className="min-w-0">{engine?.label ?? agent.engineId}</Truncated>
          </>
        ) : (
          <span className="text-muted-foreground">—</span>
        )}
      </PropertyRow>
      {model && <PropertyRow label="Model">{model.name}</PropertyRow>}
      {mode && <PropertyRow label="Mode">{mode.name}</PropertyRow>}
      {agent && (
        <PropertyRow label="Autonomy">
          {agent.autonomy === "free" ? "Works freely" : "Asks first"}
        </PropertyRow>
      )}
      <PropertyRow label="Project">{project?.name ?? "—"}</PropertyRow>
      <PropertyRow label="Branch">
        {task.branch ? (
          <>
            <Truncated className="min-w-0 font-mono text-mono">{task.branch}</Truncated>
            <CopyButton text={task.branch} label="Copy branch name" />
          </>
        ) : (
          <span className="text-muted-foreground">
            {task.isolation === "none" ? "Works in the project folder" : "Made on start"}
          </span>
        )}
      </PropertyRow>
      <PropertyRow label="Folder">
        {task.worktreePath ? (
          <>
            <Truncated className="min-w-0 font-mono text-mono">{task.worktreePath}</Truncated>
            <CopyButton text={task.worktreePath} label="Copy folder path" />
          </>
        ) : (
          <Truncated className="min-w-0 text-muted-foreground">
            {task.isolation === "none" ? (project?.path ?? "—") : "Made on start"}
          </Truncated>
        )}
      </PropertyRow>
      {task.baseRef && (
        <PropertyRow label="Started from">
          <Truncated className="min-w-0 font-mono text-mono">{task.baseRef}</Truncated>
        </PropertyRow>
      )}
      <PropertyRow label="Created">{relativeTime(task.createdAt, now)} ago</PropertyRow>
      {task.usage && (
        <PropertyRow label="Tokens">
          {formatTokens(task.usage.totalTokens)} total · {formatTokens(task.usage.inputTokens)} in ·{" "}
          {formatTokens(task.usage.outputTokens)} out
        </PropertyRow>
      )}
    </div>
  );
}

// ─── Room ────────────────────────────────────────────────────────────────────────────────

function RoomTab({ roomId }: { roomId: string }) {
  const room = useRoom(roomId).data;
  const now = useNow();
  const queryClient = useQueryClient();
  const query = useQuery({
    queryKey: ["room-messages", roomId, "inspector"],
    queryFn: ({ signal }) => api.rooms.messages(roomId, { limit: 8 }, signal),
  });
  useEffect(
    () =>
      subscribe((frame) => {
        if (frame.t === "room.message" && frame.message.roomId === roomId) {
          void queryClient.invalidateQueries({ queryKey: ["room-messages", roomId] });
        }
      }),
    [roomId, queryClient],
  );

  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center gap-2">
        <Truncated className="min-w-0 text-title-sm">{room?.name ?? "Room"}</Truncated>
        {room?.paused && <Badge variant="warning">Paused</Badge>}
        <Button variant="outline" size="sm" className="ml-auto" asChild>
          <Link to={`/rooms/${roomId}`}>Open room</Link>
        </Button>
      </div>
      {query.isLoading && <Skeleton className="h-16 w-full" />}
      {query.error && (
        <TabMessage
          tone="danger"
          title="The room's messages could not be read"
          detail={describeFailure(query.error).message}
          action={
            <Button variant="outline" size="sm" onClick={() => void query.refetch()}>
              Try again
            </Button>
          }
        />
      )}
      {query.data && query.data.messages.length === 0 && (
        <p className="text-ui text-muted-foreground">No messages in the room yet.</p>
      )}
      <ol className="flex flex-col gap-3">
        {query.data?.messages.map((message) => (
          <li key={message.id} className="flex flex-col gap-0.5">
            <span className="text-meta text-muted-foreground">
              {senderName(message.sender, message.senderTaskId, room)} ·{" "}
              {relativeTime(message.createdAt, now)}
            </span>
            <p className="line-clamp-4 text-ui whitespace-pre-wrap">{message.text}</p>
          </li>
        ))}
      </ol>
    </div>
  );
}

function TabMessage({
  title,
  detail,
  action,
  tone = "muted",
}: {
  title: string;
  detail?: string;
  action?: ReactNode;
  tone?: "muted" | "danger";
}) {
  return (
    <div
      role={tone === "danger" ? "alert" : undefined}
      className="flex flex-col items-start gap-1.5 py-2"
    >
      <p className={cn("text-ui font-medium", tone === "danger" && "text-danger-foreground")}>
        {title}
      </p>
      {detail && <p className="text-ui text-muted-foreground">{detail}</p>}
      {action && <div className="pt-1">{action}</div>}
    </div>
  );
}
