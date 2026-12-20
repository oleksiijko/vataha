import { type NewTask, newTaskSchema, type Project, type State } from "@shared/contracts";
import { newId } from "@shared/ids";
import { PROMPT_MAX } from "@shared/limits";
import { useIsMutating, useMutation, useQueryClient } from "@tanstack/react-query";
import { ArrowUpIcon, FolderIcon, MessagesSquareIcon } from "lucide-react";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate } from "react-router";
import { toast } from "sonner";
import { AgentPicker } from "@/features/agents/AgentPicker";
import { engineReadiness } from "@/features/agents/agent-form";
import { createTask, defaultAgent, useTaskWorkspace } from "@/features/new-task/launch";
import { autonomyLabel } from "@/features/settings/engine-status";
import { browserStorage, loadDraft, saveDraft } from "@/features/task/draft";
import { PromptLibrary } from "@/features/task/PromptLibrary";
import { describeFailure, type Failure } from "@/lib/failure";
import { relativeTime, useNow } from "@/lib/time";
import { Button } from "@/ui/button";
import { FailureMessage, toastFailure } from "@/ui/failure";
import { Hint } from "@/ui/help";
import { AgentAvatar } from "@/ui/identity";
import { Truncated } from "@/ui/layout";
import { StatusGlyph } from "@/ui/status";
import { useAutoGrow } from "@/ui/textarea";

interface AgentChatProps {
  project: Project;
  state: State;
}

export function AgentChat({ project, state }: AgentChatProps) {
  const navigate = useNavigate();
  const { branches, isRepo } = useTaskWorkspace(project.id);
  const client = useQueryClient();
  const mutationKey = ["start-agent-chat", project.id];
  const busy = useIsMutating({ mutationKey }) > 0;
  const joinedLaunch = useRef(busy);
  const storage = useMemo(() => ({ ...browserStorage(), shared: null }), []);
  const key = `agent-chat.${project.id}`;
  const [text, setText] = useState(() => loadDraft(storage, key));
  const [saved, setSaved] = useState(true);
  const [error, setError] = useState<Failure | null>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  useAutoGrow(field, text);
  const recipientKey = `${key}.agent`;
  const attemptKey = `${key}.attempt`;
  const attempt = useRef<string | null>(null);
  const [agentId, setAgentId] = useState(
    () => loadDraft(storage, recipientKey) || defaultAgent(state),
  );
  const agent = state.agents.find((entry) => entry.id === agentId);
  const engine = state.engines.find((entry) => entry.id === agent?.engineId);
  const ready = engineReadiness(engine).kind === "ready";
  const readOnly = agent?.autonomy === "ask" && engine?.driver === "exec";
  const blocked = busy
    ? "Starting…"
    : !agent
      ? "Choose an agent"
      : !ready
        ? "Check the agent’s engine first"
        : branches.isError
          ? "Check the project folder first"
          : isRepo === null
            ? "Checking the project…"
            : !text.trim()
              ? "Write a message first"
              : undefined;
  const now = useNow(60000);
  const recent = state.tasks
    .filter(
      (t) =>
        t.projectId === project.id &&
        t.kind === "single" &&
        t.archivedAt === null &&
        t.status !== "todo",
    )
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .slice(0, 4);

  // Another instance may have submitted this draft before we returned to the project.
  useLayoutEffect(() => {
    if (!joinedLaunch.current || busy) return;
    joinedLaunch.current = false;
    setText(loadDraft(storage, key));
  }, [busy, key, storage]);

  const launch = useMutation({
    mutationKey,
    mutationFn: (input: NewTask) => createTask(input, true),
    onSuccess: ({ task }) => {
      if (
        loadDraft(storage, key) === text &&
        loadDraft(storage, recipientKey) === agentId &&
        !saveDraft(storage, key, "")
      ) {
        toast.error("The task was created, but its draft could not be cleared.");
      }
      clearAttempt();
      if (field.current) {
        navigate(`/tasks/${task.id}`);
      } else {
        toast("Task created", {
          description: task.title,
          action: { label: "Open", onClick: () => navigate(`/tasks/${task.id}`) },
        });
      }
    },
    onError: (failure) => {
      if (field.current) setError(describeFailure(failure));
      else toastFailure("Couldn’t create the task", failure);
    },
  });

  function clearAttempt() {
    attempt.current = null;
    return saveDraft(storage, attemptKey, "");
  }

  function update(value: string, recipient = agentId) {
    setText(value);
    setAgentId(recipient);
    const reset = clearAttempt();
    setSaved(
      saveDraft(storage, recipientKey, recipient) && saveDraft(storage, key, value) && reset,
    );
    setError(null);
  }

  function start() {
    if (blocked || !agent || client.isMutating({ mutationKey })) return;
    const parsed = newTaskSchema.safeParse({
      projectId: project.id,
      agentId: agent.id,
      prompt: text,
      isolation: isRepo ? "worktree" : "none",
    });
    if (!parsed.success) {
      setError({
        message: parsed.error.issues.map((issue) => issue.message).join(" "),
        details: null,
      });
      return;
    }
    setError(null);
    // Only a deliberate edit or a confirmed creation starts a new attempt.
    const creationKey = attempt.current || loadDraft(storage, attemptKey) || newId();
    attempt.current = creationKey;
    if (!saveDraft(storage, attemptKey, creationKey)) setSaved(false);
    launch.mutate({ ...parsed.data, creationKey });
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
      <div className="mx-auto my-auto flex w-full max-w-[720px] shrink-0 flex-col gap-6 px-4 py-6 md:px-6">
        <div className="flex min-w-0 items-center gap-3">
          {agent ? (
            <AgentAvatar name={agent.name} color={agent.color} size="lg" />
          ) : (
            <MessagesSquareIcon aria-hidden className="size-6 text-muted-foreground" />
          )}
          <div className="min-w-0">
            <h2 className="text-title">
              <Truncated>{agent ? `Chat with ${agent.name}` : "Choose an agent"}</Truncated>
            </h2>
            <div className="mt-1 flex items-center gap-1.5 text-meta text-muted-foreground">
              <FolderIcon aria-hidden className="size-3.5 shrink-0" />
              <Truncated>{project.name}</Truncated>
              {agent && (readOnly || agent.autonomy === "workspace") && (
                <span className="shrink-0">· {autonomyLabel(agent.autonomy, engine?.driver)}</span>
              )}
              {isRepo !== null && (
                <span className="shrink-0">
                  {isRepo ? "· Separate copy" : "· Works in this folder"}
                </span>
              )}
              <Hint label="About agent chat">
                Starting a chat creates a task in this project.{" "}
                {isRepo
                  ? "The agent works in a separate Git worktree."
                  : "The agent works in this folder."}
                {readOnly &&
                  " This command-line agent can review files. Choose an editing agent to make changes."}
              </Hint>
            </div>
          </div>
        </div>
        <div className="space-y-2">
          <div className="@container/composer rounded-xl border border-border bg-surface has-[textarea:focus-visible]:border-ring has-[textarea:focus-visible]:ring-1 has-[textarea:focus-visible]:ring-ring">
            <textarea
              ref={field}
              aria-label="First message"
              placeholder="What should the agent work on?"
              value={text}
              maxLength={PROMPT_MAX}
              readOnly={busy}
              onChange={(event) => update(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
                  event.preventDefault();
                  start();
                }
              }}
              className="block field-sizing-content max-h-[min(30dvh,16rem)] min-h-24 w-full resize-none rounded-t-xl bg-transparent p-4 text-body outline-none placeholder:text-muted-foreground"
            />
            <div className="flex min-w-0 flex-wrap items-center gap-2 rounded-b-xl border-t border-border bg-surface-2 p-2">
              <div className="min-w-0 max-w-full flex-1 @md/composer:max-w-60">
                <AgentPicker
                  id="direct-agent"
                  agents={state.agents}
                  value={agentId}
                  disabled={busy}
                  projectId={project.id}
                  onChange={(id) => update(text, id)}
                />
              </div>
              {!busy && (
                <PromptLibrary
                  text={text}
                  onInsert={(prompt) => {
                    update(text ? `${text}\n\n${prompt}` : prompt);
                    field.current?.focus();
                  }}
                />
              )}
              <Button
                className="ml-auto"
                aria-keyshortcuts="Enter"
                disabledReason={blocked}
                onClick={start}
              >
                {busy ? "Starting…" : "Start chat"}
                <ArrowUpIcon aria-hidden />
              </Button>
            </div>
          </div>
          {agent && !ready && (
            <p className="text-ui text-warning-foreground" role="status">
              {engine?.label ?? "Engine"} needs attention.{" "}
              <Link className="underline" to="/settings?section=engines">
                Check engines
              </Link>
            </p>
          )}
          {branches.error && (
            <div className="text-ui text-danger-foreground" role="alert">
              Couldn't check the project folder.{" "}
              <Button variant="link" onClick={() => void branches.refetch()}>
                Try again
              </Button>
            </div>
          )}
          {!saved && (
            <p role="status" className="text-meta text-warning-foreground">
              Draft not saved. Copy your text before leaving.
            </p>
          )}
          {error && (
            <div className="text-ui text-danger-foreground" role="alert">
              <FailureMessage failure={error} />
            </div>
          )}
        </div>
        {recent.length > 0 && (
          <section aria-label="Recent chats">
            <div className="flex items-center justify-between px-2 text-meta text-muted-foreground">
              <h3 className="font-medium">Recent chats</h3>
              <Link to="/board" className="hover:text-foreground">
                All tasks
              </Link>
            </div>
            <ul className="mt-2">
              {recent.map((task) => {
                const sender =
                  task.launch?.name ?? state.agents.find((a) => a.id === task.agentId)?.name;
                return (
                  <li key={task.id}>
                    <Link
                      className="flex min-h-11 items-center gap-3 rounded-md px-2 py-2 hover:bg-surface-2"
                      to={`/tasks/${task.id}`}
                    >
                      <StatusGlyph status={task.status} attention={task.attention} size={14} />
                      <Truncated className="min-w-0 flex-1 text-ui">{task.title}</Truncated>
                      {sender && (
                        <Truncated className="max-w-24 text-meta text-muted-foreground">
                          {sender}
                        </Truncated>
                      )}
                      <span className="text-meta text-muted-foreground tabular-nums">
                        {relativeTime(task.updatedAt, now)}
                      </span>
                    </Link>
                  </li>
                );
              })}
            </ul>
          </section>
        )}
      </div>
    </div>
  );
}
