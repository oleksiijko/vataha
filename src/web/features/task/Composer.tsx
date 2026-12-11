import {
  type Agent,
  type Engine,
  type Item,
  type ItemOfKind,
  QUESTION_NOT_WAITING_NOTE,
  type Task,
} from "@shared/contracts";
import { ArrowUpIcon, ChevronRightIcon, ListChecksIcon, SquareIcon } from "lucide-react";
import {
  type ReactNode,
  type RefObject,
  useEffect,
  useId,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { insideLayer, isTyping } from "@/app/shortcuts";
import { api } from "@/lib/api";
import { useAgents } from "@/lib/data";
import { cn } from "@/lib/utils";
import { Button } from "@/ui/button";
import { toastFailure } from "@/ui/failure";
import { IconButton } from "@/ui/icon-button";
import { AgentAvatar } from "@/ui/identity";
import { Kbd } from "@/ui/kbd";
import { Truncated } from "@/ui/layout";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/ui/select";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/ui/tooltip";
import type { TaskActions } from "./actions";
import { PlanList } from "./blocks";
import { browserStorage, loadDraft, saveDraft } from "./draft";
import { STOP_SHORTCUT } from "./TaskHeader";
import {
  type PendingRequest,
  type Permission,
  planProgress,
  toolCommand,
  toolOf,
} from "./transcript";

export type ComposerHandle = { focus: () => void };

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
 * its placeholder says what sending does now, and a question turns sending into answering.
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
  const question = request?.kind === "question" ? request : null;
  const deliveryReview = question?.purpose === "delivery_review";
  const archived = task.archivedAt !== null;
  const begun = items.some((item) => item.turnId !== null);

  if (archived) {
    return (
      <div className="border-t border-border px-4 py-3 text-center text-ui text-muted-foreground">
        This task is archived. Its chat is read-only.
      </div>
    );
  }

  return (
    <div className="flex shrink-0 flex-col gap-2 px-4 pt-2 pb-4 md:px-6">
      <div className="mx-auto flex w-full max-w-[720px] flex-col gap-2">
        {plan && <PlanDock plan={plan} />}
        {request && (
          <RequestCard
            key={request.requestId}
            request={request}
            items={items}
            position={requests.length > 1 ? `1 of ${requests.length}` : null}
          />
        )}
        {!deliveryReview && (
          <MessageBox
            handle={handle}
            task={task}
            agent={agent}
            engine={engine}
            question={question}
            heldCount={heldCount}
            begun={begun}
            starting={task.status === "working" && !begun}
            actions={actions}
            onSent={onSent}
          />
        )}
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
function RequestCard({
  request,
  items,
  position,
}: {
  request: PendingRequest;
  items: Item[];
  position: string | null;
}) {
  const [answering, setAnswering] = useState<string | null>(null);
  const options =
    request.kind === "permission"
      ? request.options.map((o) => ({ id: o.id, label: o.name, allow: o.kind.startsWith("allow") }))
      : request.options.map((o) => ({ id: o, label: o, allow: true }));

  const answer = async (id: string) => {
    if (answering) return;
    setAnswering(id);
    try {
      if (request.kind === "permission") {
        await api.requests.answerPermission(request.requestId, { optionId: id });
      } else {
        await api.requests.answerQuestion(request.requestId, { answer: id });
      }
    } catch (error) {
      toastFailure("Could not send the answer", error);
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
      className="flex flex-col gap-3 rounded-xl border border-warning/40 bg-warning-tint p-3 [overflow-wrap:anywhere]"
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
        <p className="text-meta text-muted-foreground">
          {options.length > 0
            ? "Pick one, or type your own answer below."
            : "Type your answer below."}
          {!request.agentWaiting && ` ${QUESTION_NOT_WAITING_NOTE}`}
        </p>
      )}
    </section>
  );
}

function PermissionText({ permission, items }: { permission: Permission; items: Item[] }) {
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

function placeholderFor(task: Task, question: boolean, starting: boolean): string {
  if (question) return "Answer the question above";
  if (task.status === "todo" || starting) return "Write a message for after the start";
  if (task.status === "working" || task.attention?.kind === "permission") {
    return "Queue a message for when this turn ends";
  }
  return "Message the agent";
}

/** Why the message cannot be sent now, or null. */
function sendBlockedReason(task: Task, text: string): string | null {
  if (task.status === "todo") return "Start the task first; this stays as a draft.";
  if (task.kind === "flow") return "Messages go to the steps of a flow card, not the card.";
  if (text.trim() === "") return "Type a message first.";
  return null;
}

function MessageBox({
  handle,
  task,
  agent,
  engine,
  question,
  heldCount,
  begun,
  starting,
  actions,
  onSent,
}: {
  handle: RefObject<ComposerHandle | null>;
  task: Task;
  agent: Agent | null;
  engine: Engine | null;
  question: ItemOfKind<"question"> | null;
  heldCount: number;
  /** A turn has begun at some point. */
  begun: boolean;
  /** Working, but no turn has begun: the workspace and the agent are still being prepared. */
  starting: boolean;
  actions: TaskActions;
  onSent: () => void;
}) {
  const storage = browserStorage();
  const [text, setText] = useState(() => loadDraft(storage, task.id));
  const [sending, setSending] = useState(false);
  // Sent while starting: goes out once the first turn begins (the core refuses it until then).
  const [armed, setArmed] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const latest = useRef(text);
  latest.current = text;

  // Browsers without `field-sizing` (Firefox) grow the box here; CSS caps it at 8 lines.
  // biome-ignore lint/correctness/useExhaustiveDependencies: the text is the trigger; the height is read from the element
  useLayoutEffect(() => {
    const el = textareaRef.current;
    if (!el || CSS.supports("field-sizing", "content")) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight}px`;
  }, [text]);
  const hintId = useId();

  useImperativeHandle(handle, () => ({ focus: () => textareaRef.current?.focus() }), []);

  // Another task: its own draft.
  const taskId = task.id;
  const update = (value: string) => {
    setText(value);
    saveDraft(storage, taskId, value);
    if (value.trim() === "") setArmed(false);
  };

  const blocked = question && text.trim() !== "" ? null : sendBlockedReason(task, text);
  const working = task.status === "working";
  const showStop = working && text.trim() === "";

  const deliver = async (draft: string) => {
    const message = draft.trim();
    setSending(true);
    // Cleared at once so a slow core never invites a second send; restored on failure.
    update("");
    try {
      if (question) await api.requests.answerQuestion(question.requestId, { answer: message });
      else await api.tasks.send(taskId, { text: message });
      onSent();
    } catch (error) {
      // Put the message back above anything typed while it was in flight.
      const typed = latest.current;
      update(typed.trim() === "" ? draft : `${draft}\n${typed}`);
      toastFailure(question ? "Could not send the answer" : "Could not send the message", error);
    } finally {
      setSending(false);
    }
  };

  const send = () => {
    if (blocked || sending) return;
    if (starting && !question) setArmed(true);
    else void deliver(text);
  };

  // Once the first turn begins, the armed text goes out as it is then. A start that ends
  // without a turn (failed, stopped) leaves the text in the box, unsent.
  // biome-ignore lint/correctness/useExhaustiveDependencies: fires on the start ending; the text is read as it is then
  useEffect(() => {
    if (!armed || starting) return;
    setArmed(false);
    if (begun) void deliver(latest.current);
  }, [armed, starting, begun]);

  const hint =
    heldCount > 0
      ? `${heldCount} held ${heldCount === 1 ? "message goes" : "messages go"} out first with your next message.`
      : null;

  return (
    <div
      className={cn(
        "flex flex-col rounded-xl border border-border bg-surface shadow-popover transition-colors focus-within:border-ring",
      )}
    >
      {hint && (
        <p id={hintId} className="px-3 pt-2 text-meta text-warning-foreground">
          {hint}
        </p>
      )}
      {armed && (
        <div className="flex items-center gap-2 px-3 pt-2 text-meta text-muted-foreground">
          <span role="status">Sends when the task starts</span>
          <Button variant="ghost" size="sm" onClick={() => setArmed(false)}>
            Cancel
          </Button>
        </div>
      )}
      <label htmlFor={`${hintId}-input`} className="sr-only">
        {question ? "Your answer" : "Message"}
      </label>
      <textarea
        id={`${hintId}-input`}
        ref={textareaRef}
        value={text}
        rows={1}
        placeholder={placeholderFor(task, question !== null, starting)}
        aria-describedby={hint ? hintId : undefined}
        onChange={(event) => update(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.currentTarget.blur();
            return;
          }
          if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
          event.preventDefault();
          send();
        }}
        className="field-sizing-content max-h-[calc(8lh+1rem)] min-h-[calc(1lh+1rem)] w-full resize-none bg-transparent px-3 py-2 text-body outline-none placeholder:text-muted-foreground"
      />
      <div className="flex items-center gap-1 px-2 pb-2">
        <ComposerChoices task={task} agent={agent} engine={engine} />
        <div className="ml-auto flex items-center gap-1">
          {showStop ? (
            <IconButton
              label="Stop the agent"
              shortcut={STOP_SHORTCUT}
              variant="outline"
              className="rounded-full"
              disabledReason={actions.busy === "stop" ? "Stopping…" : undefined}
              onClick={() => void actions.stop()}
            >
              <SquareIcon className="fill-current" />
            </IconButton>
          ) : (
            <IconButton
              label={question ? "Send answer" : working ? "Queue message" : "Send message"}
              shortcut="Enter"
              variant={blocked ? "ghost" : "default"}
              className={cn(
                "rounded-full",
                !blocked && "text-primary-foreground hover:text-primary-foreground",
              )}
              disabledReason={sending ? "Sending…" : (blocked ?? undefined)}
              onClick={send}
            >
              <ArrowUpIcon />
            </IconButton>
          )}
        </div>
      </div>
    </div>
  );
}

/**
 * Agent, model and mode, as far as the core reports them. The agent can be changed before
 * the first run; model and mode are the agent's own settings (there is no per-task choice).
 */
function ComposerChoices({
  task,
  agent,
  engine,
}: {
  task: Task;
  agent: Agent | null;
  engine: Engine | null;
}) {
  const agents = useAgents().data ?? [];
  const model = engine?.models.find((m) => m.id === agent?.model) ?? null;
  const mode = engine?.modes.find((m) => m.id === agent?.engineMode) ?? null;
  // Before the start, or when the task's agent was deleted and no turn runs.
  const editable =
    task.kind === "single" &&
    (task.status === "todo" || (task.agentId === null && task.status !== "working"));

  const changeAgent = async (agentId: string) => {
    try {
      await api.tasks.update(task.id, { agentId });
    } catch (error) {
      toastFailure("Could not change the agent", error);
    }
  };

  return (
    <div className="flex min-w-0 items-center gap-1 text-meta text-muted-foreground">
      {editable && agents.length > 0 ? (
        <Select
          value={task.agentId ?? undefined}
          onValueChange={(value) => void changeAgent(value)}
        >
          <SelectTrigger
            aria-label="Agent"
            className="h-7 border-transparent bg-transparent text-meta hover:bg-accent"
          >
            <SelectValue placeholder="Choose an agent" />
          </SelectTrigger>
          <SelectContent>
            {agents.map((a) => (
              <SelectItem key={a.id} value={a.id}>
                <span className="flex items-center gap-1.5">
                  <AgentAvatar name={a.name} color={a.color} size="sm" />
                  {a.name}
                </span>
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      ) : agent ? (
        <Chip tip="The agent is fixed once the task has run.">
          <AgentAvatar name={agent.name} color={agent.color} size="sm" />
          {agent.name}
        </Chip>
      ) : null}
      {model && (
        <Chip tip={`Model, set on ${agent?.name ?? "the agent"} in Agents.`}>{model.name}</Chip>
      )}
      {mode && (
        <Chip tip={`Mode, set on ${agent?.name ?? "the agent"} in Agents.`}>{mode.name}</Chip>
      )}
    </div>
  );
}

function Chip({ tip, children }: { tip: string; children: ReactNode }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span
          // biome-ignore lint/a11y/noNoninteractiveTabindex: focusable so the tooltip can be read by keyboard
          tabIndex={0}
          className="flex h-7 min-w-0 items-center gap-1.5 truncate rounded-md px-2"
        >
          {children}
        </span>
      </TooltipTrigger>
      <TooltipContent>{tip}</TooltipContent>
    </Tooltip>
  );
}
