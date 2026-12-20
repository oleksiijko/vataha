import type { Engine, Item, Task } from "@shared/contracts";
import {
  ArchiveIcon,
  CopyIcon,
  MessageSquareIcon,
  PanelRightIcon,
  PlayIcon,
  SquareIcon,
  Trash2Icon,
} from "lucide-react";
import {
  type ReactNode,
  useCallback,
  useDeferredValue,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { Link, useParams, useSearchParams } from "react-router";
import { toast } from "sonner";
import { SHORTCUTS } from "@/app/nav";
import { type PageCommand, usePageCommands } from "@/app/page-commands";
import { insideLayer, isTyping } from "@/app/shortcuts";
import { AssemblyPage } from "@/features/assembly/AssemblyPage";
import { api } from "@/lib/api";
import { useAgent, useAgents, useEngines, useProjects, useTask } from "@/lib/data";
import { describeFailure } from "@/lib/failure";
import { useFindShortcut } from "@/lib/find-shortcut";
import { useSessionItems } from "@/lib/items";
import { useMediaQuery } from "@/lib/media";
import { useMarkTaskSeen } from "@/lib/task-read";
import { Button } from "@/ui/button";
import { copyText } from "@/ui/copy-button";
import { InlineCode } from "@/ui/inline-code";
import { PageHeader, Truncated } from "@/ui/layout";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "@/ui/sheet";
import { EmptyState, ErrorState } from "@/ui/states";
import { statusLabel } from "@/ui/status";
import { Tabs, TabsList, TabsTrigger } from "@/ui/tabs";
import { AdapterDownload } from "../settings/AdapterDownload";
import { AutoResumeNotice } from "./AutoResumeNotice";
import { useTaskActions } from "./actions";
import { WaitingPrompt } from "./blocks";
import { Composer, type ComposerHandle, RequestCard } from "./Composer";
import { Conversation, type ConversationHandle } from "./Conversation";
import { HistorySearch } from "./HistorySearch";
import { Inspector, type InspectorTab } from "./Inspector";
import { LinkedProjects } from "./LinkedProjects";
import { PullFeedbackDialog } from "./PullFeedbackDialog";
import { PullRequestDialog } from "./PullRequestDialog";
import { QuotaNotice } from "./QuotaNotice";
import { ConversationSkeleton, TaskSkeleton } from "./skeletons";
import { INSPECTOR_SHORTCUT, STOP_SHORTCUT, TaskHeader } from "./TaskHeader";
import {
  buildBlocks,
  checksCouldNotRun,
  forwardAction,
  lastActivityAt,
  latestPlan,
  noticeOffers,
  pendingRequests,
  queueState,
  streamingItemId,
  turnRunning,
} from "./transcript";

/** Wide enough for the inspector to sit beside the chat (DESIGN.md, Shell). */
const WIDE = "(min-width: 1280px)";

export function TaskPage() {
  const { taskId } = useParams();
  return <TaskChat taskId={taskId} />;
}

/** Shared chat for the full page and task sheets. */
export function TaskChat({
  taskId,
  onClose,
}: {
  taskId: string | undefined;
  onClose?: () => void;
}) {
  const query = useTask(taskId);
  const task = query.data;

  if (query.isLoading) return <TaskSkeleton />;
  if (query.error) {
    return (
      <ErrorState
        title="The task could not be loaded"
        details={describeFailure(query.error).details ?? undefined}
        action={
          <Button variant="outline" onClick={() => void query.refetch()}>
            Try again
          </Button>
        }
      />
    );
  }
  if (!task) {
    return (
      <>
        <PageHeader title="Task" />
        <EmptyState
          headline="Task not found"
          description="It may have been deleted, or the link is wrong."
          actions={[
            onClose ? (
              <Button key="back" onClick={onClose}>
                Back
              </Button>
            ) : (
              <Button key="board" asChild>
                <Link to="/board">Go to the board</Link>
              </Button>
            ),
          ]}
        />
      </>
    );
  }
  // A new task is a new page: drafts, scroll and requests never carry over.
  if (task.kind === "assembly") return <AssemblyPage key={task.id} task={task} onClose={onClose} />;
  return <TaskView key={task.id} task={task} onClose={onClose} />;
}

function TaskView({ task, onClose }: { task: Task; onClose?: () => void }) {
  const [params] = useSearchParams();
  const scope = useRef<HTMLDivElement>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const openSearch = useCallback(() => {
    setSearchOpen(true);
    searchInput.current?.focus();
    searchInput.current?.select();
  }, []);
  useFindShortcut(scope, openSearch);
  const openChanges = params.get("view") === "changes";
  const agent = useAgent(task.agentId).data ?? null;
  const project = useProjects().data?.find((p) => p.id === task.projectId) ?? null;
  const engine = useEngines().data?.find((e) => e.id === agent?.engineId) ?? null;
  const actions = useTaskActions(task, onClose);

  const fetchPage = useCallback(
    (before: number | undefined, signal: AbortSignal) =>
      api.tasks.items(task.id, { before }, signal),
    [task.id],
  );
  const session = useSessionItems({
    taskId: task.id,
    fetchPage,
  });
  const [nativeTab, setNativeTab] = useState("main");
  const nativeTabs = useMemo(() => {
    const tabs = new Map<string, string>();
    for (const item of session.items) {
      if (item.nativeSessionId) {
        const key = `${item.sessionId}/${item.nativeSessionId}`;
        if (!tabs.has(key)) tabs.set(key, `Subagent ${tabs.size + 1}`);
      }
      if (item.kind === "notice" && item.subagent) {
        const key = `${item.sessionId}/${item.subagent.id}`;
        tabs.set(key, item.subagent.title ?? tabs.get(key) ?? `Subagent ${tabs.size + 1}`);
      }
    }
    return tabs;
  }, [session.items]);
  const selectedNative = nativeTabs.has(nativeTab) ? nativeTab : "main";
  const items = useMemo(
    () =>
      session.items.filter((item) =>
        selectedNative === "main"
          ? !item.nativeSessionId && !(item.kind === "notice" && item.subagent)
          : `${item.sessionId}/${item.nativeSessionId}` === selectedNative,
      ),
    [session.items, selectedNative],
  );
  useMarkTaskSeen(
    task,
    !searchOpen && session.hasLoaded && !session.isPlaceholder && !session.error,
  );
  // Rendering a page of older items can take a moment; it never blocks typing or scrolling.
  const shown = useDeferredValue(items);
  const attentionKind = task.attention?.kind ?? null;
  const status = selectedNative === "main" ? task.status : "review";
  const streamingId = useMemo(
    () =>
      streamingItemId(shown, {
        status,
        attention: attentionKind ? { kind: attentionKind, detail: "" } : null,
      }),
    [shown, status, attentionKind],
  );
  const blocks = useMemo(
    () =>
      buildBlocks(
        shown,
        { status, attention: attentionKind ? { kind: attentionKind, detail: "" } : null },
        streamingId,
      ),
    [shown, status, attentionKind, streamingId],
  );
  const requests = useMemo(
    () => (session.isPlaceholder || task.archivedAt !== null ? [] : pendingRequests(items)),
    [items, session.isPlaceholder, task.archivedAt],
  );
  const plan = useMemo(() => latestPlan(items), [items]);
  const heldCount = useMemo(
    () =>
      items.filter((item) => item.kind === "user_message" && queueState(item, task) === "held")
        .length,
    [items, task],
  );
  const lastEventAt = lastActivityAt(items.slice(-50), task.activityAt);
  const forward = forwardAction(task);

  // ─── Inspector: beside the chat when wide, a sheet otherwise ────────────────────────────
  const windowWide = useMediaQuery(WIDE);
  const wide = windowWide && !onClose;
  const [desktopInspectorOpen, setDesktopInspectorOpen] = useState(
    () => openChanges || task.status === "review",
  );
  const [mobileInspectorOpen, setMobileInspectorOpen] = useState(() => !wide && openChanges);
  const inspectorOpen = wide ? desktopInspectorOpen : mobileInspectorOpen;
  const setInspectorOpen = wide ? setDesktopInspectorOpen : setMobileInspectorOpen;
  // A desktop panel is a preference; a phone sheet is an explicit action for this visit.
  useEffect(() => {
    if (wide) setMobileInspectorOpen(false);
  }, [wide]);
  const [tab, setTab] = useState<InspectorTab>(() =>
    !openChanges && checksCouldNotRun(task) ? "checks" : "changes",
  );
  const statusKey = `${task.status}:${attentionKind ?? ""}`;
  const previousStatus = useRef(statusKey);
  useEffect(() => {
    if (previousStatus.current === statusKey) return;
    previousStatus.current = statusKey;
    // Review is a destination: the changes come first. While the agent works, the chat does.
    if (task.status === "review") {
      setTab("changes");
      if (wide) setInspectorOpen(true);
    } else if (task.status === "working") {
      if (wide) setInspectorOpen(false);
    } else if (checksCouldNotRun(task) !== null) {
      setTab("checks");
      if (wide) setInspectorOpen(true);
    }
  }, [statusKey, task, wide, setInspectorOpen]);
  const toggleInspector = useCallback(() => setInspectorOpen((open) => !open), [setInspectorOpen]);
  // The pull request dialog lives here: the inspector remounts when the window crosses WIDE.
  const [pullRequestFrom, setPullRequestFrom] = useState<HTMLElement | null>(null);
  const [feedbackOpen, setFeedbackOpen] = useState(false);
  const [pullRequestOpen, setPullRequestOpen] = useState(false);
  const openPullRequest = useCallback((from: HTMLElement) => {
    setPullRequestFrom(from);
    setPullRequestOpen(true);
  }, []);

  // ─── Keyboard ───────────────────────────────────────────────────────────────────────────
  const composer = useRef<ComposerHandle>(null);
  const insert = useCallback((text: string) => composer.current?.insert(text), []);
  const conversation = useRef<ConversationHandle>(null);
  const canStop = task.archivedAt === null && turnRunning(task);
  const stop = actions.stop;
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const mod = event.metaKey || event.ctrlKey;
      if (mod && !event.altKey && event.key === ".") {
        if (!canStop || insideLayer(event.target)) return;
        event.preventDefault();
        void stop();
        return;
      }
      if (mod || event.altKey || isTyping(event.target) || insideLayer(event.target)) return;
      const key = event.key.toLowerCase();
      if (key === INSPECTOR_SHORTCUT.toLowerCase()) {
        event.preventDefault();
        toggleInspector();
      } else if (key === SHORTCUTS.compose.toLowerCase() && task.archivedAt === null) {
        event.preventDefault();
        composer.current?.focus();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [canStop, stop, toggleInspector, task.archivedAt]);

  // ─── Palette ────────────────────────────────────────────────────────────────────────────
  const forwardRun = forward && !forward.disabledReason ? forward : null;
  const commands = useMemo(() => {
    const group = "This task";
    const list: PageCommand[] = [];
    if (forwardRun) {
      const run = {
        start: actions.start,
        stop: actions.stop,
        continue: actions.resume,
        "resume-room": actions.resumeRoom,
        done: actions.markDone,
      }[forwardRun.action];
      list.push({
        id: `task-${forwardRun.action}`,
        group,
        label: FORWARD_COMMAND[forwardRun.action],
        icon: forwardRun.action === "stop" ? SquareIcon : PlayIcon,
        shortcut: forwardRun.action === "stop" ? STOP_SHORTCUT : undefined,
        run: () => void run(),
      });
    } else if (canStop) {
      list.push({
        id: "task-stop",
        group,
        label: "Stop the agent",
        icon: SquareIcon,
        shortcut: STOP_SHORTCUT,
        run: () => void actions.stop(),
      });
    }
    list.push({
      id: "task-details",
      group,
      label: inspectorOpen ? "Hide task details" : "Show task details",
      icon: PanelRightIcon,
      shortcut: INSPECTOR_SHORTCUT,
      run: toggleInspector,
    });
    if (task.archivedAt === null) {
      list.push({
        id: "task-write",
        group,
        label: "Write a message",
        icon: MessageSquareIcon,
        shortcut: SHORTCUTS.compose,
        // The palette returns focus to its opener as it closes; focus after that.
        run: () => setTimeout(() => composer.current?.focus(), 0),
      });
    }
    const branch = task.branch;
    if (branch) {
      list.push({
        id: "task-copy-branch",
        group,
        label: "Copy branch name",
        icon: CopyIcon,
        run: () => void copyText(branch).then((ok) => ok && toast("Branch name copied")),
      });
    }
    if (task.archivedAt === null) {
      list.push({
        id: "task-archive",
        group,
        label: "Archive the task",
        icon: ArchiveIcon,
        run: () => void actions.archive(),
      });
    }
    list.push({
      id: "task-delete",
      group,
      label: "Delete the task…",
      icon: Trash2Icon,
      run: () => actions.setDeleteState({ step: "confirm" }),
    });
    return list;
  }, [forwardRun, canStop, actions, inspectorOpen, toggleInspector, task.archivedAt, task.branch]);
  usePageCommands(commands);

  // ─── Screen-reader announcements ────────────────────────────────────────────────────────
  const [announcement, announce] = useAnnouncer();
  useStatusAnnouncements(task, items, streamingId, announce);

  const failedStart =
    task.status === "needs_you" &&
    task.attention?.kind === "failed" &&
    !session.isLoading &&
    items.length === 0;

  const inspector = (
    <Inspector
      task={task}
      agent={agent}
      engine={engine}
      project={project}
      items={items}
      partial={session.hasMore}
      tab={tab === "room" && !task.roomId ? "changes" : tab}
      onTabChange={setTab}
      actions={actions}
      onOpenPullRequest={openPullRequest}
      onOpenFeedback={() => setFeedbackOpen(true)}
    />
  );

  let body: ReactNode;
  if (session.isLoading && items.length === 0) {
    body = (
      <div className="min-h-0 flex-1">
        <ConversationSkeleton />
      </div>
    );
  } else if (session.error && items.length === 0) {
    body = (
      <ErrorState
        title="The chat could not be loaded"
        details={describeFailure(session.error).details ?? undefined}
        action={
          <Button variant="outline" onClick={() => void session.refetch()}>
            Try again
          </Button>
        }
      />
    );
  } else {
    body = (
      <Conversation
        taskId={task.id}
        onInsert={selectedNative === "main" ? insert : undefined}
        launch={selectedNative === "main" ? task.launch : undefined}
        assistant={nativeTabs.get(selectedNative)}
        handle={conversation}
        working={selectedNative === "main" && task.status === "working"}
        activity={selectedNative === "main" ? task.activity : null}
        readOnly={task.archivedAt !== null || selectedNative !== "main"}
        offers={noticeOffers(task)}
        blocks={blocks}
        lastEventAt={lastEventAt}
        hasMore={session.hasMore}
        loadOlder={session.loadOlder}
        loadingOlder={session.loadingOlder}
        olderError={session.olderError}
        header={
          selectedNative !== "main" ? (
            <p className="px-4 py-2 text-meta text-muted-foreground">
              Native subagent conversation · read only
            </p>
          ) : failedStart ? (
            <StartFailed task={task} engine={engine} />
          ) : items.length === 0 && task.status === "todo" ? (
            <FirstPrompt task={task} agentName={agent?.name ?? null} />
          ) : task.status === "working" &&
            !items.some((item) => item.turnId !== null || item.kind === "user_message") ? (
            <WaitingPrompt text={task.prompt} />
          ) : null
        }
      />
    );
  }

  return (
    <div ref={scope} className="flex min-h-0 flex-1 flex-col">
      <TaskHeader
        onBack={onClose}
        task={task}
        agent={agent}
        project={project}
        forward={forward}
        actions={actions}
        inspectorOpen={inspectorOpen}
        onToggleInspector={toggleInspector}
        onSearch={openSearch}
      />
      {nativeTabs.size > 0 && (
        <Tabs value={selectedNative} onValueChange={setNativeTab} className="min-w-0 px-4">
          <TabsList aria-label="Agent conversations" className="overflow-x-auto">
            <TabsTrigger value="main">Main</TabsTrigger>
            {[...nativeTabs].map(([id, title]) => (
              <TabsTrigger key={id} value={id} className="max-w-64 shrink-0 truncate">
                {title}
                {session.items.some(
                  (item) =>
                    item.kind === "permission" &&
                    item.status === "pending" &&
                    `${item.sessionId}/${item.nativeSessionId}` === id,
                )
                  ? " · Needs you"
                  : ""}
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>
      )}
      {task.linkedTaskIds?.length ? <LinkedProjects task={task} /> : null}
      {!task.refreshLaunch && task.archivedAt === null && task.status !== "done" && (
        <QuotaNotice task={task} agent={agent} />
      )}
      <AutoResumeNotice key={task.id} task={task} />
      <div className="flex min-h-0 flex-1">
        <div className="flex min-w-0 flex-1 flex-col">
          {searchOpen ? (
            <HistorySearch
              task={task}
              inputRef={searchInput}
              onClose={() => {
                setSearchOpen(false);
                if (task.archivedAt === null) composer.current?.focus();
                else
                  scope.current
                    ?.querySelector<HTMLElement>('button[aria-label="More actions"]')
                    ?.focus();
              }}
            >
              {body}
            </HistorySearch>
          ) : (
            body
          )}
          {session.error && items.length > 0 && (
            <div className="mx-auto w-full max-w-[720px] px-4 md:px-6">
              <p role="alert" className="flex items-center gap-2 text-meta text-danger-foreground">
                <Truncated className="min-w-0">
                  Could not refresh the chat: {describeFailure(session.error).message}
                </Truncated>
                <Button variant="ghost" size="sm" onClick={() => void session.refetch()}>
                  Try again
                </Button>
              </p>
            </div>
          )}
          {task.archivedAt === null &&
            !failedStart &&
            engineProblem(engine) &&
            task.status !== "done" && <EngineProblem engine={engine as Engine} />}
          {selectedNative === "main" ? (
            <Composer
              handle={composer}
              task={task}
              agent={agent}
              engine={engine}
              items={items}
              requests={requests}
              plan={plan && task.status !== "done" ? plan : null}
              heldCount={heldCount}
              actions={actions}
              onSent={() => {
                conversation.current?.jumpToLatest();
                announce(
                  task.status === "working"
                    ? "Message queued. It goes out when the turn ends."
                    : "Message sent.",
                );
              }}
            />
          ) : (
            <div className="grid gap-2 p-3">
              {requests.slice(0, 1).map((request) => (
                <RequestCard
                  key={request.id}
                  request={request}
                  items={items}
                  position={requests.length > 1 ? `1 of ${requests.length}` : null}
                />
              ))}
            </div>
          )}
        </div>
        {wide && inspectorOpen && (
          <aside
            aria-label="Task details"
            className="flex w-[400px] shrink-0 flex-col border-l border-border pt-2"
            data-testid="inspector"
          >
            {inspector}
          </aside>
        )}
      </div>
      {!wide && (
        <Sheet open={inspectorOpen} onOpenChange={setInspectorOpen}>
          <SheetContent className="gap-0 p-0 pt-3" data-testid="inspector">
            <SheetTitle className="sr-only">Task details</SheetTitle>
            <SheetDescription className="sr-only">
              Changes, checks and details of this task.
            </SheetDescription>
            <div className="flex min-h-0 flex-1 flex-col pr-10">{inspector}</div>
          </SheetContent>
        </Sheet>
      )}
      {feedbackOpen && task.pullRequest && (
        <PullFeedbackDialog
          task={task}
          pull={task.pullRequest}
          agentName={task.refreshLaunch ? agent?.name : (task.launch?.name ?? agent?.name)}
          onClose={() => setFeedbackOpen(false)}
        />
      )}
      {task.branch && (
        <PullRequestDialog
          task={task}
          open={pullRequestOpen}
          onOpenChange={setPullRequestOpen}
          opener={pullRequestFrom}
        />
      )}
      <div role="status" aria-live="polite" className="sr-only" data-testid="announcer">
        {announcement}
      </div>
    </div>
  );
}

const FORWARD_COMMAND = {
  start: "Start the task",
  stop: "Stop the agent",
  continue: "Continue the task",
  "resume-room": "Resume the room",
  done: "Mark the task done",
} as const;

// ─── States inside the chat ──────────────────────────────────────────────────────────────

function FirstPrompt({ task, agentName }: { task: Task; agentName: string | null }) {
  const anyAgent = (useAgents().data ?? []).length > 0;
  return (
    <section
      aria-label="Task prompt"
      className="mt-3 rounded-xl border border-border bg-surface-2 p-4 [overflow-wrap:anywhere]"
      data-testid="first-prompt"
    >
      <h2 className="flex items-center gap-2 font-medium text-ui">
        <MessageSquareIcon aria-hidden className="size-4 text-muted-foreground" /> Task prompt
      </h2>
      <div className="my-2 text-body whitespace-pre-wrap">{task.prompt}</div>
      <p className="text-meta text-muted-foreground">
        {agentName ? (
          `Start sends this to ${agentName}.`
        ) : task.kind === "flow" ? (
          "A flow card starts when its flow runs."
        ) : anyAgent ? (
          "Choose an agent below, then start."
        ) : (
          <>
            There is no agent yet.{" "}
            <Link to="/agents" className="underline underline-offset-2">
              Make one
            </Link>
            , then choose it here.
          </>
        )}
      </p>
    </section>
  );
}

/** A session that never started: the engine's own words and what fixes it. */
function StartFailed({ task, engine }: { task: Task; engine: Engine | null }) {
  const problem = engineProblem(engine);
  return (
    <div
      role="alert"
      className="flex flex-col gap-2 rounded-xl bg-danger-tint p-4"
      data-testid="start-failed"
    >
      <p className="text-title-sm text-danger-foreground">The task could not start</p>
      <pre className="font-mono text-mono whitespace-pre-wrap">{task.attention?.detail}</pre>
      {engine?.adapter && engine.adapter.state !== "ready" ? (
        <AdapterDownload engine={engine} />
      ) : (
        <p className="text-ui">
          {problem && engine ? (
            <InlineCode
              text={`${engine.label}: ${problem} ${engine.installHint} Then press Continue.`}
            />
          ) : (
            "Fix what the message names, then press Continue to try again."
          )}{" "}
          <Link to="/settings?section=engines" className="underline underline-offset-2">
            Engine settings
          </Link>
        </p>
      )}
    </div>
  );
}

/** The engine is missing, broken or signed out, as detection last saw it. */
function engineProblem(engine: Engine | null): string | null {
  const status = engine?.status;
  if (!status) return null;
  if (!status.installed) return status.problem ?? "It is not installed.";
  return status.problem ?? status.notice;
}

function EngineProblem({ engine }: { engine: Engine }) {
  if (engine.adapter && engine.adapter.state !== "ready")
    return (
      <div className="mx-auto w-full max-w-[720px] px-4 md:px-6">
        <AdapterDownload engine={engine} />
      </div>
    );
  const notice = engine.status?.installed === true && !engine.status.problem;
  return (
    <div className="mx-auto w-full max-w-[720px] px-4 md:px-6" data-testid="engine-problem">
      <div
        role="alert"
        className="flex flex-col gap-1 rounded-lg bg-warning-tint px-3 py-2 text-ui"
      >
        <p className="font-medium text-warning-foreground">
          {notice ? `${engine.label} needs attention` : `${engine.label} cannot run right now`}
        </p>
        <p>
          <InlineCode text={engineProblem(engine) ?? ""} />
        </p>
        <p className="text-meta text-muted-foreground">
          {/* A notice carries its own fix; the install hint is for a missing or broken engine. */}
          {!notice && <InlineCode text={`${engine.installHint} `} />}
          <Link to="/settings?section=engines" className="underline underline-offset-2">
            Engine settings
          </Link>
        </p>
      </div>
    </div>
  );
}

// ─── Announcements ───────────────────────────────────────────────────────────────────────

/** A polite live region's text; the same words twice are still read twice. */
function useAnnouncer(): [string, (text: string) => void] {
  const [text, setText] = useState("");
  const flip = useRef(false);
  /** Announcements made in the same commit (a turn ending says two things), read together. */
  const batch = useRef<string[]>([]);
  const announce = useCallback((next: string) => {
    if (batch.current.length === 0) queueMicrotask(() => (batch.current = []));
    batch.current.push(next);
    const joined = batch.current.join(" ");
    flip.current = !flip.current;
    setText(flip.current ? joined : `${joined} `);
  }, []);
  return [text, announce];
}

const ANNOUNCE_MAX = 300;

/**
 * Reads out what matters once: a status change, and each agent message when it is complete
 * (never token by token).
 */
function useStatusAnnouncements(
  task: Task,
  items: Item[],
  streamingId: string | null,
  announce: (text: string) => void,
) {
  const statusKey = `${task.status}:${task.attention?.kind ?? ""}:${task.attention?.detail ?? ""}`;
  const previousStatus = useRef(statusKey);
  useEffect(() => {
    if (previousStatus.current === statusKey) return;
    previousStatus.current = statusKey;
    const label = statusLabel(task.status, task.attention);
    if (task.status === "working") announce("The agent is working.");
    else if (task.status === "review") announce("The agent finished. Ready for review.");
    else if (task.status === "needs_you") announce(`${label}: ${task.attention?.detail ?? ""}`);
    else if (task.status === "done") announce("The task is done.");
  }, [statusKey, task, announce]);

  const itemsRef = useRef(items);
  itemsRef.current = items;
  const previousStreaming = useRef(streamingId);
  useEffect(() => {
    const finished = previousStreaming.current;
    previousStreaming.current = streamingId;
    if (!finished || finished === streamingId) return;
    const item = itemsRef.current.find((i) => i.id === finished);
    if (item?.kind !== "agent_message" || item.text.trim() === "") return;
    const text =
      item.text.length > ANNOUNCE_MAX ? `${item.text.slice(0, ANNOUNCE_MAX)}…` : item.text;
    announce(`The agent says: ${text}`);
  }, [streamingId, announce]);
}
