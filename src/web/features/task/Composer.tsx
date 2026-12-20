import { formatAtToken } from "@shared/at-refs";
import { MAX_ATTACHMENT_BYTES } from "@shared/composer-tools";
import {
  type Agent,
  type Engine,
  type Item,
  type ItemOfKind,
  QUESTION_NOT_WAITING_NOTE,
  type Task,
} from "@shared/contracts";
import { useQueryClient } from "@tanstack/react-query";
import {
  ArrowUpIcon,
  BookmarkIcon,
  ChevronRightIcon,
  Clock3Icon,
  CornerDownLeftIcon,
  ListChecksIcon,
  PaperclipIcon,
  SquareIcon,
} from "lucide-react";
import { type RefObject, useEffect, useId, useImperativeHandle, useRef, useState } from "react";
import { toast } from "sonner";
import { insideLayer, isTyping } from "@/app/shortcuts";
import { AgentPicker } from "@/features/agents/AgentPicker";
import { api } from "@/lib/api";
import { applyLocally, reloadAfterConflict, useAgents } from "@/lib/data";
import { useGuardedAction } from "@/lib/guarded-action";
import { cn } from "@/lib/utils";
import { Button } from "@/ui/button";
import { FailureMessage, toastFailure } from "@/ui/failure";
import { Hint } from "@/ui/help";
import { IconButton } from "@/ui/icon-button";
import { Kbd } from "@/ui/kbd";
import { Truncated } from "@/ui/layout";
import { Attachments } from "./Attachments";
import type { TaskActions } from "./actions";
import { PlanList } from "./blocks";
import { ComposerTools } from "./ComposerTools";
import { useMessageDraft } from "./message-draft";
import { ReferenceField } from "./ReferenceField";
import { SavedMessages } from "./SavedMessages";
import { messageSendReason, useSavedMessages } from "./saved-messages";
import { STOP_SHORTCUT } from "./TaskHeader";
import { TaskLaunchButton } from "./TaskLaunchDetails";
import {
  type PendingRequest,
  type Permission,
  planProgress,
  toolCommand,
  toolOf,
} from "./transcript";

export type ComposerHandle = { focus: () => void; insert: (text: string) => void };

type ComposerProps = {
  handle: RefObject<ComposerHandle | null>;
  task: Task;
  agent: Agent | null;
  engine: Engine | null;
  items: Item[];
  requests: PendingRequest[];
  plan: ItemOfKind<"plan"> | null;
  heldCount: number;
  actions: TaskActions;
  /** Called after a message went out, so the chat can jump to it. */
  onSent: () => void;
};

/**
 * The docked request card and plan, then the message box. The box can always be typed in;
 * its placeholder says whether Enter sends or saves. Questions have their own answer field.
 */
export function Composer({
  handle,
  task,
  agent,
  engine,
  items,
  requests,
  plan,
  heldCount,
  actions,
  onSent,
}: ComposerProps) {
  const request = requests[0] ?? null;
  const archived = task.archivedAt !== null;
  const begun = items.some((item) => item.turnId !== null);
  // The first message is visible before the engine finishes negotiating its launch.
  const starting =
    task.status === "working" &&
    (!begun || (task.launch != null && task.launch.effectiveModel === undefined));

  const sendBlocked = starting
    ? "The task is starting."
    : request
      ? "Answer the request above to send messages."
      : (messageSendReason(task) ?? (!begun ? "Waiting for the first message" : undefined));

  if (archived) {
    return (
      <div className="border-t border-border px-4 py-3 text-ui">
        <p className="text-center text-muted-foreground">
          This task is archived. Its chat is read-only.
        </p>
        <SavedMessages task={task} />
      </div>
    );
  }

  return (
    <div className="flex max-h-[78%] shrink-0 flex-col gap-2 overflow-y-auto px-4 pt-2 pb-4 md:px-6">
      <div className="mx-auto flex w-full max-w-[720px] shrink-0 flex-col gap-2">
        {plan && <PlanDock plan={plan} />}
        {request && (
          <RequestCard
            key={request.requestId}
            request={request}
            items={items}
            position={requests.length > 1 ? `1 of ${requests.length}` : null}
          />
        )}
        <MessageBox
          handle={handle}
          task={task}
          agent={agent}
          engine={engine}
          heldCount={heldCount}
          sendBlocked={sendBlocked}
          actions={actions}
          onSent={onSent}
        />
        <SavedMessages task={task} onSent={onSent} sendBlocked={sendBlocked} />
      </div>
    </div>
  );
}

// ─── Plan ────────────────────────────────────────────────────────────────────────────────

function PlanDock({ plan }: { plan: ItemOfKind<"plan"> }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const { done, total } = planProgress(plan);
  return (
    <div className="rounded-lg border border-border bg-surface" data-testid="plan-dock">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen((v) => !v)}
        className="flex h-8 w-full items-center gap-2 rounded-lg px-3 text-ui hover:bg-accent"
      >
        <ListChecksIcon aria-hidden className="size-4 text-muted-foreground" />
        <span>Plan</span>
        <span className="text-muted-foreground">
          {done} of {total} done
        </span>
        <ChevronRightIcon
          aria-hidden
          className={cn(
            "ml-auto size-4 text-muted-foreground transition-transform",
            open && "rotate-90",
          )}
        />
      </button>
      {open && (
        <PlanList
          id={id}
          entries={plan.entries}
          className="max-h-60 overflow-y-auto px-3 pt-1 pb-3"
        />
      )}
    </div>
  );
}

// ─── Requests ────────────────────────────────────────────────────────────────────────────

/**
 * A permission or question waiting for the user, with its options as buttons. Digits pick
 * an option when no field has focus.
 */
export function RequestCard({
  request,
  items,
  position,
}: {
  request: PendingRequest;
  items: Item[];
  position: string | null;
}) {
  const queryClient = useQueryClient();
  const [answerText, setAnswerText] = useState("");
  const [answering, setAnswering] = useState<string | null>(null);
  const options =
    request.kind === "permission"
      ? request.options.map((o) => ({
          id: o.id,
          label: request.planReview
            ? o.kind.startsWith("allow")
              ? o.kind === "allow_always"
                ? `Approve plan · ${o.name}`
                : "Approve plan"
              : "Reject plan"
            : o.name,
          allow: o.kind.startsWith("allow"),
        }))
      : request.options.map((o) => ({ id: o, label: o, allow: true }));

  const answer = async (id: string) => {
    if (answering) return;
    setAnswering(id);
    try {
      if (request.kind === "permission") {
        await api.requests.answerPermission(request.requestId, {
          optionId: id,
          ...(request.planReview
            ? {
                expectedRevision: request.planReview.revision,
                expectedPlanText: request.planReview.text,
              }
            : {}),
        });
      } else {
        await api.requests.answerQuestion(request.requestId, { answer: id });
      }
    } catch (error) {
      toastFailure("Could not send the answer", error);
      try {
        await reloadAfterConflict(error, queryClient, {});
      } catch (reloadError) {
        toastFailure("Could not refresh the conversation", reloadError);
      }
      setAnswering(null);
    }
  };

  const answerRef = useRef(answer);
  answerRef.current = answer;
  const optionIds = options.map((o) => o.id).join("\u0000");
  useEffect(() => {
    const ids = optionIds.split("\u0000");
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (isTyping(event.target) || insideLayer(event.target)) return;
      const index = Number(event.key) - 1;
      const id = Number.isInteger(index) && index >= 0 ? ids[index] : undefined;
      if (!id) return;
      event.preventDefault();
      void answerRef.current(id);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [optionIds]);

  const firstAllow = options.findIndex((o) => o.allow);
  const deliveryReview = request.kind === "question" && request.purpose === "delivery_review";
  const savingLabel = deliveryReview ? "Saving…" : "Sending…";
  let label = request.kind === "permission" ? "Permission request" : "Question";
  if (deliveryReview) label = "Delivery review";
  return (
    <section
      aria-label={label}
      data-testid="request-card"
      className="flex max-h-[min(35dvh,24rem)] flex-col gap-3 overflow-y-auto rounded-xl border border-warning/40 bg-warning-tint p-3 [overflow-wrap:anywhere]"
    >
      <div className="flex items-start justify-between gap-2">
        {request.kind === "permission" ? (
          <PermissionText permission={request} items={items} />
        ) : (
          <div className="flex min-w-0 flex-col gap-0.5">
            <span className="text-meta text-warning-foreground">
              {deliveryReview ? "Review message delivery" : "The agent asks"}
            </span>
            <p className="text-body whitespace-pre-wrap">{request.text}</p>
          </div>
        )}
        {position && <span className="shrink-0 text-meta text-muted-foreground">{position}</span>}
      </div>
      {options.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {options.map((option, index) => (
            <Button
              key={option.id}
              variant={index === (firstAllow === -1 ? 0 : firstAllow) ? "default" : "outline"}
              disabled={answering !== null}
              aria-keyshortcuts={index < 9 ? String(index + 1) : undefined}
              className="h-auto min-h-8 max-w-full py-1 text-left whitespace-normal"
              onClick={() => void answer(option.id)}
            >
              {answering === option.id ? savingLabel : option.label}
              {index < 9 && (
                <Kbd className="ml-0.5 border-current/20 bg-transparent text-current opacity-70">
                  {index + 1}
                </Kbd>
              )}
            </Button>
          ))}
        </div>
      )}
      {deliveryReview && (
        <p className="text-meta text-muted-foreground">
          Resend repeats the saved message. Discard removes it from the queue.
        </p>
      )}
      {request.kind === "question" && !deliveryReview && (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            if (answerText.trim()) void answer(answerText.trim());
          }}
          className="flex flex-col gap-2"
        >
          <textarea
            aria-label="Your answer"
            placeholder="Answer the question above"
            value={answerText}
            onChange={(event) => setAnswerText(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
                event.preventDefault();
                if (answerText.trim()) void answer(answerText.trim());
              }
            }}
            className="min-h-16 rounded-md border border-border bg-surface p-2 text-body focus-visible:ring-2 focus-visible:ring-ring"
          />
          <Button type="submit" disabled={answering !== null || !answerText.trim()}>
            Send answer
          </Button>
          <p className="text-meta text-muted-foreground">
            {options.length > 0
              ? "Pick one, or type your own answer below."
              : "Type your answer below."}
            {!request.agentWaiting && ` ${QUESTION_NOT_WAITING_NOTE}`}
          </p>
        </form>
      )}
    </section>
  );
}

function PermissionText({ permission, items }: { permission: Permission; items: Item[] }) {
  if (permission.planReview)
    return (
      <div className="grid min-w-0 gap-2">
        <span className="font-medium text-ui">Review the agent’s plan</span>
        <div className="max-h-72 overflow-auto whitespace-pre-wrap text-body">
          {permission.planReview.text}
        </div>
      </div>
    );
  const tool = toolOf(items, permission);
  const command = toolCommand(tool);
  const where = tool?.locations.map((l) => l.path).join(", ");
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <span className="text-meta text-warning-foreground">The agent asks for permission</span>
      <p className="text-body">{tool ? tool.title : "Allow a tool call?"}</p>
      {command && (
        <pre className="overflow-x-auto rounded-md bg-surface p-2 font-mono text-mono whitespace-pre-wrap">
          $ {command}
        </pre>
      )}
      {!command && where && (
        <Truncated className="font-mono text-mono text-muted-foreground">{where}</Truncated>
      )}
    </div>
  );
}

// ─── The message box ─────────────────────────────────────────────────────────────────────

function MessageBox({
  handle,
  task,
  agent,
  engine,
  heldCount,
  sendBlocked,
  actions,
  onSent,
}: {
  handle: RefObject<ComposerHandle | null>;
  task: Task;
  agent: Agent | null;
  engine: Engine | null;
  heldCount: number;
  sendBlocked?: string;
  actions: TaskActions;
  onSent: () => void;
}) {
  const client = useQueryClient();
  const buffer = useMessageDraft("task", task.id);
  const { text, update } = buffer;
  const sending = buffer.pending === "send";
  const uploading = buffer.pending === "upload";
  const choosingAgent = useGuardedAction();
  const uploadInput = useRef<HTMLInputElement>(null);
  const saved = useSavedMessages(task.id);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  const deliveryId = useId();

  function insert(value: string) {
    const current = buffer.read().text;
    update(current ? `${current}\n\n${value}` : value);
    textareaRef.current?.focus();
  }
  useImperativeHandle(handle, () => ({ focus: () => textareaRef.current?.focus(), insert }));

  // Another task: its own draft.
  const taskId = task.id;
  const changeAgent = (agentId: string) =>
    choosingAgent.run(
      async () => {
        const updated = await api.tasks.update(task.id, { agentId });
        applyLocally({ t: "task.updated", task: updated });
      },
      (error) => toastFailure("Could not change the agent", error),
    );

  const attachBlocked =
    !task.worktreePath && task.isolation !== "none"
      ? "Start this task before attaching files."
      : undefined;

  async function attach(files: File[]) {
    if (attachBlocked) {
      toastFailure("Could not attach the file", new Error(attachBlocked));
      return;
    }
    if (choosingAgent.isRunning() || !buffer.begin("upload")) {
      toast.error("Wait for the current action to finish, then attach the files again.");
      return;
    }
    try {
      for (const file of files) {
        if (file.size === 0 || file.size > MAX_ATTACHMENT_BYTES)
          throw new Error("Choose a nonempty file smaller than 5 MB.");
        const bytes = new Uint8Array(await file.arrayBuffer());
        let binary = "";
        for (let i = 0; i < bytes.length; i += 8192)
          binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
        const result = await api.composer.upload(task.id, {
          name: file.name,
          data: btoa(binary),
          expectedRevision: task.revision,
        });
        const current = buffer.read().text;
        const value = `${current}${current ? "\n" : ""}${formatAtToken(result.path)}`;
        update(value);
      }
    } catch (error) {
      await reloadAfterConflict(error, client, { queryKey: ["state"] });
      toastFailure("Could not attach the file", error);
    } finally {
      buffer.finish();
      if (uploadInput.current) uploadInput.current.value = "";
    }
  }

  const working = task.status === "working";
  const showStop = working && text.trim() === "";

  const deliver = async (draft: string) => {
    const message = draft.trim();
    if (!buffer.begin("send")) return;
    // Cleared at once so a slow core never invites a second send; restored on failure.
    update("");
    try {
      await api.tasks.send(taskId, { text: message, expectedRevision: task.revision });
      onSent();
    } catch (error) {
      // Put the message back above anything typed while it was in flight.
      const typed = buffer.read().text;
      update(typed.trim() === "" ? draft : `${draft}\n${typed}`);
      await reloadAfterConflict(error, client, { queryKey: ["state"] });
      toastFailure("Could not send the message", error);
    } finally {
      buffer.finish();
    }
  };

  const busyReason = choosingAgent.busy
    ? "Changing agent…"
    : uploading
      ? "Attaching…"
      : sending
        ? "Sending…"
        : buffer.pending === "save"
          ? "Saving…"
          : undefined;
  const unavailable =
    busyReason ?? (saved.busy ? "Saving…" : !text.trim() ? "Type a message first." : undefined);
  const saveBlocked =
    unavailable ??
    (!saved.data
      ? saved.isError
        ? "Reload saved messages first."
        : "Loading saved messages…"
      : undefined);

  const save = async () => {
    if (saveBlocked || !saved.data || choosingAgent.isRunning()) return;
    if (!buffer.begin("save")) return;
    try {
      if (await saved.write({ action: "add", text, expectedRevision: saved.data.revision })) {
        if (buffer.read().text === text) update("");
      }
    } finally {
      buffer.finish();
    }
  };
  const send = () => {
    if (unavailable || choosingAgent.isRunning()) return;
    if (sendBlocked) void save();
    else void deliver(text);
  };

  const delivery = sendBlocked ?? (working ? "Queued messages go out after this turn" : null);

  return (
    <section
      aria-label="Message composer"
      className="@container/composer rounded-xl border border-border bg-surface-2 transition-colors has-[textarea:focus-visible]:border-ring has-[textarea:focus-visible]:ring-1 has-[textarea:focus-visible]:ring-ring"
    >
      <div className="flex min-w-0 flex-col gap-1.5 px-3 py-2 @md/composer:flex-row @md/composer:items-center @md/composer:justify-between">
        <ComposerChoices
          task={task}
          agent={agent}
          changing={choosingAgent.busy}
          onChange={(value) => void changeAgent(value)}
        />
        {delivery && (
          <div className="flex items-center gap-1.5 text-meta text-muted-foreground @md/composer:shrink-0">
            <Clock3Icon aria-hidden className="size-3.5 shrink-0" />
            <span id={deliveryId} role="status">
              {delivery}
            </span>
            <Hint label="About message delivery">
              {sendBlocked
                ? "Enter saves this message here. Saved messages never go out automatically."
                : "Enter adds a message to the queue. Save for later keeps it here until you choose Send."}
            </Hint>
          </div>
        )}
      </div>
      <div className="rounded-[inherit] rounded-t-none border-t border-border bg-surface">
        {!buffer.saved && (
          <p role="status" className="px-4 pt-2 text-meta text-warning-foreground">
            Couldn't save this draft. Copy your text before reloading.
          </p>
        )}
        {heldCount > 0 && (
          <p role="status" className="px-3 pt-2 text-meta text-warning-foreground">
            {heldCount} held {heldCount === 1 ? "message goes" : "messages go"} out first with your
            next message.
          </p>
        )}
        <ReferenceField
          task={task}
          inputRef={textareaRef}
          value={text}
          onChange={update}
          disabled={choosingAgent.busy}
          className="min-h-[calc(2lh+1rem)] focus-visible:ring-0"
          describedBy={delivery ? deliveryId : undefined}
          placeholder={
            sendBlocked
              ? "Write a message to save for later"
              : working
                ? "Queue a message for when this turn ends"
                : "Message the agent"
          }
          onSubmit={send}
          onFiles={(files) => void attach(files)}
        />
        <Attachments taskId={task.id} text={text} onChange={update} />
        {saved.failure && (
          <div role="alert" className="px-3 py-2 text-meta text-danger-foreground">
            <FailureMessage failure={saved.failure} />
          </div>
        )}
        <div className="flex flex-wrap items-center justify-between gap-1 p-2 pt-1">
          <div className="flex flex-wrap items-center gap-0.5">
            <input
              ref={uploadInput}
              type="file"
              multiple
              className="hidden"
              aria-label="Attach files"
              onChange={(event) => void attach(Array.from(event.target.files ?? []))}
            />
            <IconButton
              label={uploading ? "Attaching…" : "Attach files"}
              disabledReason={attachBlocked ?? busyReason}
              onClick={() => uploadInput.current?.click()}
            >
              <PaperclipIcon />
            </IconButton>
            <span aria-hidden className="mx-1 h-4 border-l border-border" />
            <ComposerTools
              agent={agent}
              task={task}
              engine={engine}
              text={text}
              onInsert={insert}
            />
          </div>
          <div className="ml-auto flex items-center gap-1">
            {sendBlocked ? (
              <Button
                variant="outline"
                className="border-muted-foreground/30 px-2.5"
                aria-keyshortcuts="Enter"
                disabledReason={saveBlocked}
                onClick={() => void save()}
              >
                <BookmarkIcon aria-hidden />
                {saved.busy ? "Saving…" : "Save for later"}
                <CornerDownLeftIcon
                  aria-hidden
                  className="ml-1 hidden size-3.5 text-muted-foreground @md/composer:inline"
                />
              </Button>
            ) : (
              <IconButton
                label="Save for later"
                disabledReason={saveBlocked}
                onClick={() => void save()}
              >
                <BookmarkIcon />
              </IconButton>
            )}
            {showStop ? (
              <IconButton
                label="Stop the agent"
                shortcut={STOP_SHORTCUT}
                variant="outline"
                disabledReason={actions.busy === "stop" ? "Stopping…" : undefined}
                onClick={() => void actions.stop()}
              >
                <SquareIcon className="fill-current" />
              </IconButton>
            ) : (
              !sendBlocked && (
                <Button
                  aria-label={working ? "Queue message" : "Send message"}
                  aria-keyshortcuts="Enter"
                  disabledReason={unavailable}
                  onClick={send}
                >
                  {sending ? "Sending…" : working ? "Queue" : "Send"} <ArrowUpIcon aria-hidden />
                </Button>
              )
            )}
          </div>
        </div>
      </div>
    </section>
  );
}

/**
 * Agent, model and mode, as far as the core reports them. The agent can be changed before
 * the first run; model and mode are the agent's own settings (there is no per-task choice).
 */
function ComposerChoices({
  task,
  agent,
  changing,
  onChange,
}: {
  task: Task;
  agent: Agent | null;
  changing: boolean;
  onChange: (agentId: string) => void;
}) {
  const agents = useAgents().data ?? [];
  // Before the start, or when the task's agent was deleted and no turn runs.
  const editable =
    task.kind === "single" &&
    (task.status === "todo" || (task.agentId === null && task.status !== "working"));

  return (
    <div className="flex min-w-0 items-center gap-1 text-meta text-muted-foreground">
      <span className="mr-1 shrink-0 font-medium">Agent</span>
      {editable ? (
        <AgentPicker
          id={`composer-agent-${task.id}`}
          agents={agents}
          value={task.agentId ?? ""}
          projectId={task.projectId}
          disabled={changing}
          onChange={onChange}
        />
      ) : (
        <TaskLaunchButton task={task} agent={agent} compact />
      )}
    </div>
  );
}
