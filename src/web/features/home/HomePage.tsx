import { type SetupView, sendMessageSchema } from "@shared/contracts";
import { setupEngineAvailability } from "@shared/setup-engine";
import { useQueryClient } from "@tanstack/react-query";
import {
  FolderPlusIcon,
  ListChecksIcon,
  PlusIcon,
  RotateCcwIcon,
  WorkflowIcon,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "react-router";
import { openNewTask } from "@/app/dialog-store";
import { engineReadiness } from "@/features/agents/agent-form";
import { Conversation, type ConversationHandle } from "@/features/task/Conversation";
import { browserStorage, loadDraft, saveDraft } from "@/features/task/draft";
import { ConversationSkeleton } from "@/features/task/skeletons";
import { buildBlocks, lastActivityAt, streamingItemId } from "@/features/task/transcript";
import { api } from "@/lib/api";
import { useCurrentProject } from "@/lib/current-project";
import {
  readAgain,
  SETUP_PROPOSALS_KEY,
  useActiveSetupProposals,
  useSetup,
  useStateQuery,
} from "@/lib/data";
import { describeFailure, type Failure } from "@/lib/failure";
import { useGuardedAction } from "@/lib/guarded-action";
import { mergeOlderPage } from "@/lib/items";
import { useKeepFocus } from "@/lib/keep-focus";
import { SETUP_KEY } from "@/lib/setup-store";
import { Button } from "@/ui/button";
import { ConfirmDialog } from "@/ui/confirm-dialog";
import { FailureMessage } from "@/ui/failure";
import { VatahaMark } from "@/ui/identity";
import { PageHeader } from "@/ui/layout";
import { Segmented } from "@/ui/segmented";
import { Skeleton } from "@/ui/skeleton";
import { ErrorState } from "@/ui/states";
import { AgentChat } from "./AgentChat";
import { GetStartedCard } from "./GetStartedCard";
import { HOME_DRAFT, prefillDraft } from "./home";
import { SetupComposer } from "./SetupComposer";

const SUGGESTIONS = [
  {
    icon: FolderPlusIcon,
    label: "Set up a project",
    prompt: "Help me set up a project and choose an agent for it.",
  },
  {
    icon: ListChecksIcon,
    label: "Break down a goal",
    prompt: "Help me break down a goal into small, testable tasks.",
  },
  {
    icon: WorkflowIcon,
    label: "Build a flow",
    prompt: "Create a flow that plans, builds, and reviews a change.",
  },
] as const;

const CHAT_MODE = "vataha.home.chat";
const SETUP_OFFERS = { continue: false, send: true };

export function HomePage() {
  const setup = useSetup();
  const active = useActiveSetupProposals();
  const state = useStateQuery();
  const client = useQueryClient();
  const [params, setParams] = useSearchParams();
  const storage = useMemo(browserStorage, []);
  const [lastMode] = useState(() => {
    try {
      return storage.tab?.getItem(CHAT_MODE);
    } catch {
      return null;
    }
  });
  const mode = params.get("chat");
  useEffect(() => {
    if (mode !== "agent" && mode !== "setup") return;
    try {
      storage.tab?.setItem(CHAT_MODE, mode);
    } catch {
      // The URL still carries the choice when this tab blocks storage.
    }
  }, [mode, storage]);
  const [text, setText] = useState(() => prefillDraft(loadDraft(storage, HOME_DRAFT), params));
  // Editing or clearing a setup draft must not decide which chat is open.
  const [openedWithDraft] = useState(() => Boolean(text.trim()));
  const latestText = useRef(text);
  latestText.current = text;
  const [saved, setSaved] = useState(true);
  const [error, setError] = useState<Failure | null>(null);
  const [resetOpen, setResetOpen] = useState(false);
  const guard = useGuardedAction();
  const olderGuard = useGuardedAction();
  const [olderError, setOlderError] = useState<unknown>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const conversation = useRef<ConversationHandle>(null);
  const root = useRef<HTMLDivElement>(null);
  useKeepFocus(root);

  const update = useCallback(
    (value: string) => {
      latestText.current = value;
      setText(value);
      setSaved(saveDraft(storage, HOME_DRAFT, value));
    },
    [storage],
  );

  useEffect(() => {
    if (!params.has("describe") && !params.has("prompt")) return;
    update(prefillDraft(latestText.current, params));
    const remaining = new URLSearchParams(params);
    remaining.delete("describe");
    remaining.delete("prompt");
    if ((mode ?? lastMode) === "agent") remaining.set("chat", "setup");
    setParams(remaining, { replace: true });
    input.current?.focus();
  }, [params, setParams, update, lastMode, mode]);

  const insert = useCallback(
    (value: string) => {
      const draft = latestText.current;
      update(draft ? `${draft}\n\n${value}` : value);
      input.current?.focus();
    },
    [update],
  );

  const view = setup.data;
  const hasEngine =
    state.data?.engines.some((engine) => setupEngineAvailability(engine) === "ready") ?? false;
  const taskEngine =
    !hasEngine && state.data?.engines.find((engine) => engineReadiness(engine).kind === "ready");
  const working = view?.turn?.status === "running";
  const hasPlan = active.data?.some((item) => item.status === "pending") ?? false;
  const applying = active.data?.some((item) => item.status === "applying") ?? false;
  const chatState = useMemo(
    () => ({ status: working ? ("working" as const) : ("review" as const), attention: null }),
    [working],
  );
  const blocks = useMemo(() => {
    const loaded = view?.items ?? [];
    const ids = new Set(loaded.map((item) => item.id));
    const items = [
      ...loaded,
      ...(active.data ?? []).filter(
        (item) => item.sessionId === view?.session?.id && !ids.has(item.id),
      ),
    ].sort((a, b) => a.seq - b.seq);
    return buildBlocks(items, chatState, streamingItemId(items, chatState));
  }, [view?.items, view?.session?.id, active.data, chatState]);

  const requestedProposal = params.get("proposal");
  const focusedProposal = useRef<string | null>(null);
  useEffect(() => {
    if (!requestedProposal || blocks.length === 0 || focusedProposal.current === requestedProposal)
      return;
    if (conversation.current?.focusItem(`proposal-${requestedProposal}`))
      focusedProposal.current = requestedProposal;
  }, [requestedProposal, blocks]);

  const send = () => {
    if (guard.isRunning() || !hasEngine || !latestText.current.trim()) return;
    const parsed = sendMessageSchema.safeParse({ text: latestText.current });
    if (!parsed.success) {
      setError({
        message: parsed.error.issues.map((issue) => issue.message).join(" "),
        details: null,
      });
      return;
    }
    const submitted = latestText.current;
    void guard.run(
      async () => {
        setError(null);
        await api.setup.send(parsed.data);
        if (latestText.current === submitted) update("");
        await readAgain(client, { queryKey: SETUP_KEY });
        conversation.current?.jumpToLatest();
        input.current?.focus();
      },
      (failure) => setError(describeFailure(failure)),
    );
  };

  const loadOlder = () =>
    olderGuard.run(async () => {
      const oldest = view?.items[0];
      if (!view?.hasMore || !oldest) return;
      setOlderError(null);
      const page = await api.setup.get(undefined, oldest.seq);
      client.setQueryData<SetupView>(SETUP_KEY, (current) =>
        current?.session?.id === page.session?.id && current
          ? { ...current, ...mergeOlderPage(current, page) }
          : current,
      );
    }, setOlderError);

  const failed = setup.error ?? state.error ?? active.error;
  const loading = setup.isPending || state.isPending || active.isPending;
  const empty = view?.items.length === 0;
  const project = useCurrentProject();
  const requestedChat = mode ?? lastMode;
  const direct =
    project &&
    state.data &&
    !requestedProposal &&
    !params.has("describe") &&
    !params.has("prompt") &&
    (requestedChat === "agent" ||
      (!requestedChat && empty && !openedWithDraft && taskEngine && state.data.agents.length > 0));
  const choose = (prompt: string) => {
    update(prefillDraft(latestText.current, new URLSearchParams({ describe: prompt })));
    input.current?.focus();
  };

  return (
    <div ref={root} className="flex min-h-0 flex-1 flex-col">
      <PageHeader
        title="Home"
        action={
          <>
            {project && (
              <Segmented
                label="Chat mode"
                options={[
                  { value: "agent", label: "Agent chat" },
                  { value: "setup", label: "Setup" },
                ]}
                value={direct ? "agent" : "setup"}
                onValueChange={(chat) => setParams({ chat }, { replace: true })}
              />
            )}
            {!direct &&
              (view?.items.length || text.trim() ? (
                <Button
                  variant="ghost"
                  size="sm"
                  disabledReason={
                    guard.busy
                      ? "Wait for the current action"
                      : applying
                        ? "A plan is being applied"
                        : undefined
                  }
                  onClick={() => setResetOpen(true)}
                >
                  <RotateCcwIcon />
                  <span className={project ? "max-sm:sr-only" : undefined}>Start over</span>
                </Button>
              ) : hasEngine && state.data?.projects.length ? (
                <Button onClick={() => openNewTask()}>
                  <PlusIcon aria-hidden />
                  <span className="max-sm:sr-only">New task</span>
                </Button>
              ) : undefined)}
          </>
        }
      />
      {direct && project && state.data ? (
        <AgentChat key={project.id} project={project} state={state.data} />
      ) : loading ? (
        <>
          <ConversationSkeleton />
          <div className="mx-auto mt-auto w-full max-w-[720px] px-4 pb-4 md:px-6">
            <Skeleton className="h-28 rounded-xl" />
          </div>
        </>
      ) : failed && (!view || !state.data) ? (
        <ErrorState
          title="Home could not be loaded"
          description={describeFailure(failed).message}
          details={describeFailure(failed).details ?? undefined}
          action={
            <Button variant="outline" onClick={() => void readAgain(client)}>
              Try again
            </Button>
          }
        />
      ) : state.data && view ? (
        <>
          {failed && (
            <div
              role="alert"
              className="mx-auto w-full max-w-[720px] px-4 text-ui text-danger-foreground"
            >
              <FailureMessage failure={describeFailure(failed)} />
              <Button variant="link" onClick={() => void readAgain(client)}>
                Try again
              </Button>
            </div>
          )}
          {empty ? (
            <div className="mx-auto mt-auto flex min-h-0 w-full max-w-[720px] flex-col items-center gap-4 overflow-y-auto px-4 py-4 text-center md:px-6">
              <VatahaMark className="size-12 text-foreground" />
              {taskEngine ? (
                <>
                  <h2 className="text-display break-words">
                    {taskEngine.label} is ready for tasks
                  </h2>
                  <Button onClick={() => openNewTask()}>Start a new task</Button>
                </>
              ) : (
                <>
                  <h2 className="text-display">What should the crew do?</h2>
                  <div className="flex flex-wrap justify-center gap-2">
                    {SUGGESTIONS.map(({ icon: Icon, label, prompt }) => (
                      <Button
                        key={label}
                        variant="outline"
                        size="sm"
                        disabledReason={!hasEngine ? "Set up an engine first" : undefined}
                        onClick={() => choose(prompt)}
                      >
                        <Icon aria-hidden className="text-muted-foreground" />
                        {label}
                      </Button>
                    ))}
                  </div>
                </>
              )}
            </div>
          ) : (
            <Conversation
              assistant="Setup assistant"
              onInsert={hasEngine ? insert : undefined}
              key={view.session?.id ?? "notices"}
              handle={conversation}
              working={working && !hasPlan}
              offers={SETUP_OFFERS}
              blocks={blocks}
              lastEventAt={lastActivityAt(view.items, view.session?.createdAt ?? 0)}
              hasMore={view.hasMore}
              loadOlder={loadOlder}
              loadingOlder={olderGuard.busy}
              olderError={olderError}
            />
          )}
          <div
            className={`mx-auto flex w-full max-w-[720px] shrink-0 flex-col gap-3 px-4 pb-4 pt-3 md:px-6 md:pb-6 ${empty ? "mb-auto" : ""}`}
          >
            <GetStartedCard state={state.data} />
            {error && (
              <div
                role="alert"
                className="rounded-lg bg-danger-tint p-3 text-ui text-danger-foreground"
              >
                <FailureMessage failure={error} />
              </div>
            )}
            {!saved && (
              <p role="status" className="text-meta text-warning-foreground">
                Your browser could not save this draft. Copy it before reloading.
              </p>
            )}
            <SetupComposer
              input={input}
              text={text}
              onChange={update}
              onSend={send}
              hasEngine={hasEngine}
              tasksOnly={Boolean(taskEngine)}
              busy={guard.busy}
              working={working}
              hasPlan={hasPlan}
            />
            <p role="status" className="sr-only">
              {hasPlan
                ? "A plan is ready for your review"
                : working
                  ? "The assistant is working"
                  : hasEngine
                    ? "Ready for your message"
                    : "Setup chat unavailable"}
            </p>
          </div>
        </>
      ) : null}
      <ConfirmDialog
        open={resetOpen}
        onOpenChange={setResetOpen}
        title="Start over?"
        confirmLabel="Start over"
        actionGuard={guard}
        onFocusLost={() => {
          input.current?.focus();
          return true;
        }}
        onConfirm={async () => {
          const reset = await api.setup.reset();
          update("");
          setError(null);
          setOlderError(null);
          // A reset must replace history, including older pages that were loaded locally.
          await client.cancelQueries({ queryKey: SETUP_KEY });
          client.setQueryData<SetupView>(SETUP_KEY, (current) =>
            current?.session?.id === reset.session?.id ? current : reset,
          );
          await readAgain(client, { queryKey: SETUP_KEY });
          await readAgain(client, { queryKey: SETUP_PROPOSALS_KEY });
        }}
      >
        <p>
          This deletes the setup conversation and your draft, stops the assistant, and cancels
          unanswered plans. Items already created stay.
        </p>
      </ConfirmDialog>
    </div>
  );
}
