import {
  type Item,
  type ItemOfKind,
  QUESTION_NOT_WAITING_NOTE,
  type Task,
} from "@shared/contracts";
import type * as React from "react";
import { useRef, useState } from "react";
import { Link } from "react-router";
import { runTaskCommand } from "@/features/board/task-actions";
import { ConfigReviewCard } from "@/features/project/ConfigReviewCard";
import { ApiError, api } from "@/lib/api";
import { applyLocally, queryClient, STATE_KEY } from "@/lib/data";
import { INBOX_GROUPS, type InboxEntry, type Proposal, useInbox } from "@/lib/inbox";
import { useSessionItems } from "@/lib/items";
import { useKeepFocus } from "@/lib/keep-focus";
import { relativeTime, useNow } from "@/lib/time";
import { cn } from "@/lib/utils";
import { Button } from "@/ui/button";
import { toastFailure } from "@/ui/failure";
import { InlineCode } from "@/ui/inline-code";
import { Input } from "@/ui/input";
import { PageHeader, Truncated } from "@/ui/layout";
import { ErrorState, ListSkeleton } from "@/ui/states";
import { needsYouEdge, StatusGlyph } from "@/ui/status";

/** Inbox: everything that waits for the user, most urgent first, answerable in place. */
export function InboxPage() {
  const { entries, state, setup, reviews } = useInbox();
  const page = useRef<HTMLDivElement>(null);
  useKeepFocus(page);
  // One element around every state, so the place kept for the keyboard survives them.
  const frame = (children: React.ReactNode) => (
    <div ref={page} className="contents">
      {children}
    </div>
  );

  if (state.isPending || reviews.isPending) {
    return frame(
      <>
        <PageHeader title="Inbox" />
        <ListSkeleton className="p-6" />
      </>,
    );
  }
  if (state.isError) {
    return frame(
      <>
        <PageHeader title="Inbox" />
        <ErrorState
          title="Could not load the inbox"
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

  const reviewsFailed = reviews.error ? (
    <p
      role="status"
      className="flex flex-wrap items-center gap-2 px-6 pb-6 text-meta text-muted-foreground"
    >
      Configuration reviews could not be loaded.
      <Button variant="link" size="sm" onClick={() => void reviews.refetch()}>
        Try again
      </Button>
    </p>
  ) : null;
  const setupFailed = setup.error ? (
    <p className="flex items-center gap-2 px-6 pb-6 text-meta text-muted-foreground" role="status">
      Setup proposals could not be loaded.
      <Button variant="link" size="sm" className="h-auto p-0" onClick={() => void setup.refetch()}>
        Try again
      </Button>
    </p>
  ) : null;

  if (entries.length === 0) {
    return frame(
      <>
        <PageHeader title="Inbox" />
        <p className="flex flex-1 items-center justify-center text-body text-muted-foreground">
          {reviews.error ? "Loaded items need no action." : "Nothing needs you."}
        </p>
        {setupFailed}
        {reviewsFailed}
      </>,
    );
  }

  return frame(
    <>
      <PageHeader title="Inbox" />
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto grid max-w-3xl gap-6 px-6 py-6">
          {INBOX_GROUPS.map((group) => {
            const rows = entries.filter((entry) => entry.group === group.id);
            if (rows.length === 0) return null;
            const headingId = `inbox-${group.id}`;
            return (
              <section key={group.id} aria-labelledby={headingId} data-inbox-group={group.id}>
                <h2
                  id={headingId}
                  className="mb-1 flex items-center gap-2 px-3 font-medium text-meta text-muted-foreground"
                >
                  {group.label}
                  <span className="tabular-nums">{rows.length}</span>
                </h2>
                <ul className="grid gap-px">
                  {rows.map((entry) => (
                    <li key={entry.key} data-focus-row={entry.key}>
                      <InboxRow entry={entry} />
                    </li>
                  ))}
                </ul>
              </section>
            );
          })}
        </div>
        {setupFailed}
        {reviewsFailed}
      </div>
    </>,
  );
}

function InboxRow({ entry }: { entry: InboxEntry }) {
  switch (entry.kind) {
    case "assembly":
      return (
        <RowFrame
          glyph={<StatusGlyph status="review" />}
          title={<TaskTitle task={entry.task} />}
          need="Every part has landed or been excluded."
          since={entry.since}
        >
          <Button size="sm" variant="outline" asChild>
            <Link to={`/tasks/${entry.task.id}?finish=1`}>Finish</Link>
          </Button>
        </RowFrame>
      );
    case "config":
      return <ConfigReviewCard review={entry.review} />;
    case "proposal":
      return <ProposalRow proposal={entry.proposal} />;
    case "room":
      return <RoomRow entry={entry} />;
    case "task":
      return entry.group === "requests" ? (
        <RequestRow task={entry.task} />
      ) : (
        <TaskRow entry={entry} />
      );
  }
}

/** The shared row frame: glyph, title, what is needed, and the answer underneath. */
function RowFrame({
  glyph,
  title,
  need,
  since,
  children,
}: {
  glyph: React.ReactNode;
  title: React.ReactNode;
  need: React.ReactNode;
  since: number;
  children?: React.ReactNode;
}) {
  const now = useNow(30_000);
  return (
    <div
      data-testid="inbox-row"
      className={cn("relative grid gap-2 rounded-lg px-3 py-3 hover:bg-accent/40", needsYouEdge)}
    >
      <div className="flex min-w-0 items-start gap-2">
        <span className="mt-0.5 shrink-0">{glyph}</span>
        <div className="grid min-w-0 flex-1 gap-0.5">
          <div className="flex min-w-0 items-baseline gap-2">
            <Truncated className="min-w-0 font-medium text-ui">{title}</Truncated>
            <span className="ml-auto shrink-0 text-meta text-muted-foreground tabular-nums">
              {relativeTime(since, now)}
            </span>
          </div>
          <div className="text-ui text-muted-foreground break-words">{need}</div>
        </div>
      </div>
      {children && <div className="flex flex-wrap items-center gap-2 pl-6">{children}</div>}
    </div>
  );
}

const TaskTitle = ({ task }: { task: Task }) => (
  <Link to={`/tasks/${task.id}`} className="hover:underline">
    {task.title}
  </Link>
);

/** Outlined when it is the row's only way forward, so it still reads as a button. */
const OpenTask = ({
  task,
  label = "Open",
  only = false,
}: {
  task: Task;
  label?: string;
  only?: boolean;
}) => (
  <Button variant={only ? "outline" : "ghost"} size="sm" asChild>
    <Link to={`/tasks/${task.id}`}>{label}</Link>
  </Button>
);

/**
 * Runs one answer at a time for a row, and reports a refusal titled `failure`. `null` is for
 * actions that report their own failure (the task commands). A 409 means the row is out of
 * date (answered elsewhere while the live socket missed it): `onConflict` reloads it.
 */
function useAnswer(onConflict?: () => void) {
  const [busy, setBusy] = useState(false);
  const run = async (failure: string | null, action: () => Promise<unknown>) => {
    if (busy) return;
    setBusy(true);
    try {
      await action();
    } catch (error) {
      if (failure !== null) toastFailure(failure, error);
      if (error instanceof ApiError && error.status === 409) onConflict?.();
    } finally {
      setBusy(false);
    }
  };
  return { busy, run };
}

/** The newest unanswered permission or question among a task's items, with its tool call. */
function pendingRequest(items: readonly Item[]) {
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i];
    if ((item?.kind === "permission" || item?.kind === "question") && item.status === "pending") {
      const call =
        item.kind === "permission"
          ? items.find(
              (other): other is ItemOfKind<"tool_call"> =>
                other.kind === "tool_call" && other.toolCallId === item.toolCallId,
            )
          : undefined;
      return { request: item, call };
    }
  }
  return null;
}

/** A permission or question, answered here: the agent is blocked until then. */
function RequestRow({ task }: { task: Task }) {
  const items = useSessionItems({
    queryKey: ["items", "task", task.id],
    fetchPage: (before, signal) => api.tasks.items(task.id, { before }, signal),
    refetchWhileNoSession: task.status,
  });
  const found = pendingRequest(items.items);
  // The request and the task's status, as the core has them now.
  const reload = () => {
    void items.refetch();
    void queryClient.invalidateQueries({ queryKey: STATE_KEY });
  };
  const detail = task.attention?.detail ?? "Waiting for your answer";

  if (!found) {
    return (
      <RowFrame
        glyph={<StatusGlyph status={task.status} attention={task.attention} />}
        title={<TaskTitle task={task} />}
        need={detail}
        since={task.updatedAt}
      >
        <OpenTask task={task} label="Open task" only />
      </RowFrame>
    );
  }
  const { request, call } = found;
  if (request.kind === "permission") {
    return (
      <RowFrame
        glyph={<StatusGlyph status={task.status} attention={task.attention} />}
        title={<TaskTitle task={task} />}
        need={
          <>
            Asks to {call?.title ? <span className="text-foreground">{call.title}</span> : detail}
          </>
        }
        since={task.updatedAt}
      >
        <PermissionAnswers request={request} task={task} onConflict={reload} />
      </RowFrame>
    );
  }
  return (
    <RowFrame
      glyph={<StatusGlyph status={task.status} attention={task.attention} />}
      title={<TaskTitle task={task} />}
      need={
        <>
          <span className="whitespace-pre-line text-foreground">{request.text}</span>
          {!request.agentWaiting && (
            <span className="block text-muted-foreground">{QUESTION_NOT_WAITING_NOTE}</span>
          )}
        </>
      }
      since={task.updatedAt}
    >
      <QuestionAnswers request={request} task={task} onConflict={reload} />
    </RowFrame>
  );
}

const REJECTS = new Set(["reject_once", "reject_always"]);

type AnswersProps<K extends "permission" | "question"> = {
  request: ItemOfKind<K>;
  task: Task;
  onConflict: () => void;
};

function PermissionAnswers({ request, task, onConflict }: AnswersProps<"permission">) {
  const { busy, run } = useAnswer(onConflict);
  const answer = (optionId: string) =>
    run("Could not send the answer", () =>
      api.requests.answerPermission(request.requestId, { optionId }),
    );
  return (
    <>
      {request.options.map((option, index) => (
        <Button
          key={option.id}
          size="sm"
          variant={index === 0 ? "default" : REJECTS.has(option.kind) ? "ghost" : "outline"}
          disabled={busy}
          onClick={() => void answer(option.id)}
        >
          {option.name}
        </Button>
      ))}
      <OpenTask task={task} />
    </>
  );
}

function QuestionAnswers({ request, task, onConflict }: AnswersProps<"question">) {
  const { busy, run } = useAnswer(onConflict);
  const [text, setText] = useState("");
  const [empty, setEmpty] = useState(false);
  const answer = (value: string) =>
    run("Could not send the answer", () =>
      api.requests.answerQuestion(request.requestId, { answer: value }),
    );
  const inputId = `answer-${request.requestId}`;
  return (
    <>
      {request.options.map((option) => (
        <Button
          key={option}
          size="sm"
          variant="outline"
          disabled={busy}
          onClick={() => void answer(option)}
        >
          {option}
        </Button>
      ))}
      <form
        className="flex min-w-60 flex-1 flex-wrap items-center gap-x-2 gap-y-1"
        onSubmit={(event) => {
          event.preventDefault();
          if (text.trim() !== "") void answer(text.trim());
        }}
      >
        <label htmlFor={inputId} className="sr-only">
          Your answer
        </label>
        <Input
          id={inputId}
          className="h-7 w-auto flex-1"
          placeholder={request.options.length > 0 ? "Or write an answer" : "Write an answer"}
          value={text}
          aria-invalid={empty || undefined}
          aria-describedby={empty ? `${inputId}-error` : undefined}
          onChange={(event) => {
            setText(event.target.value);
            setEmpty(false);
          }}
          // Send is disabled while the field is empty, so Enter would do nothing: say why.
          onKeyDown={(event) => {
            if (event.key === "Enter" && text.trim() === "") setEmpty(true);
          }}
        />
        <Button
          type="submit"
          size="sm"
          disabled={busy}
          disabledReason={text.trim() === "" ? "Write an answer first" : undefined}
        >
          Send
        </Button>
        {empty && (
          <p id={`${inputId}-error`} className="basis-full text-meta text-danger-foreground">
            Write an answer first
          </p>
        )}
      </form>
      <OpenTask task={task} />
    </>
  );
}

/** Failed, interrupted, waiting for approval, a room pause with no room, checks failed. */
function TaskRow({ entry }: { entry: Extract<InboxEntry, { kind: "task" }> }) {
  const { task } = entry;
  const { busy, run } = useAnswer();
  const kind = task.attention?.kind;
  const glyph = <StatusGlyph status={task.status} attention={task.attention} />;

  if (entry.group === "checks") {
    const rounds = task.checks?.rounds ?? 0;
    return (
      <RowFrame
        glyph={glyph}
        title={<TaskTitle task={task} />}
        need={
          <InlineCode
            text={
              task.checks?.summary ??
              `The checks still fail after ${rounds} ${rounds === 1 ? "round" : "rounds"} of fixes.`
            }
          />
        }
        since={entry.since}
      >
        <OpenTask task={task} label="Review" only />
        <Button
          size="sm"
          variant="ghost"
          disabled={busy}
          onClick={() => void run(null, () => runTaskCommand(task, "markDone"))}
        >
          Mark done
        </Button>
      </RowFrame>
    );
  }

  const resume = kind === "failed" ? "Retry" : kind === "interrupted" ? "Continue" : null;
  const fallback =
    kind === "gate"
      ? "A flow waits for your approval."
      : kind === "room_paused"
        ? "Its room is paused."
        : "Needs you.";
  return (
    <RowFrame
      glyph={glyph}
      title={<TaskTitle task={task} />}
      need={<InlineCode text={task.attention?.detail || fallback} />}
      since={entry.since}
    >
      {resume && (
        <Button
          size="sm"
          disabled={busy}
          onClick={() =>
            void run(null, () =>
              runTaskCommand(task, "resume", `Could not ${resume.toLowerCase()} the task`),
            )
          }
        >
          {resume}
        </Button>
      )}
      <OpenTask
        task={task}
        label={kind === "gate" ? "Open to approve" : kind === "landing" ? "Open part" : "Open"}
        only={!resume}
      />
      {kind === "landing" && task.parentTaskId && (
        <Button size="sm" variant="ghost" asChild>
          <Link to={`/tasks/${task.parentTaskId}`}>Open integration</Link>
        </Button>
      )}
    </RowFrame>
  );
}

function RoomRow({ entry }: { entry: Extract<InboxEntry, { kind: "room" }> }) {
  const { room, tasks } = entry;
  const { busy, run } = useAnswer();
  const held =
    tasks.length === 0
      ? ""
      : ` ${tasks.length === 1 ? "1 task waits" : `${tasks.length} tasks wait`} for it.`;
  return (
    <RowFrame
      glyph={<StatusGlyph status="needs_you" attention={{ kind: "room_paused", detail: "" }} />}
      title={
        <Link to={`/rooms/${room.id}`} className="hover:underline">
          {room.name}
        </Link>
      }
      need={`${room.pauseReason ?? "The room is paused."}${held}`}
      since={entry.since}
    >
      <Button
        size="sm"
        disabled={busy}
        onClick={() =>
          void run("Could not resume the room", async () => {
            applyLocally({ t: "room.updated", room: await api.rooms.resume(room.id) });
          })
        }
      >
        Resume
      </Button>
      <Button variant="ghost" size="sm" asChild>
        <Link to={`/rooms/${room.id}`}>Open room</Link>
      </Button>
    </RowFrame>
  );
}

const OP_WORD: Record<Proposal["items"][number]["op"], string> = {
  add_project: "project",
  create_agent: "agent",
  create_task: "task",
  create_flow: "flow",
  create_room: "room",
  set_project_commands: "command change",
  add_connection: "connection",
};

/** "2 agents and 1 task". */
function proposalContents(proposal: Proposal): string {
  const counts = new Map<string, number>();
  for (const item of proposal.items) {
    const word = OP_WORD[item.op];
    counts.set(word, (counts.get(word) ?? 0) + 1);
  }
  const parts = [...counts].map(([word, n]) => `${n} ${n === 1 ? word : `${word}s`}`);
  return parts.length <= 1
    ? (parts[0] ?? "")
    : `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`;
}

function ProposalRow({ proposal }: { proposal: Proposal }) {
  const { busy, run } = useAnswer();
  const contents = proposalContents(proposal);
  const count = proposal.items.length;
  return (
    <RowFrame
      glyph={<StatusGlyph status="needs_you" />}
      title={proposal.summary}
      need={
        contents
          ? `The setup assistant proposes ${contents}.`
          : "The setup assistant proposes a change."
      }
      since={proposal.createdAt}
    >
      <Button
        size="sm"
        disabled={busy}
        disabledReason={count === 0 ? "This proposal has nothing to create" : undefined}
        onClick={() =>
          void run("Could not apply the proposal", () =>
            // The items as proposed; editing them is the setup chat's card, in Home.
            api.requests.answerProposal(proposal.proposalId, { decision: "apply" }),
          )
        }
      >
        {count === 1 ? "Create it" : `Create all ${count}`}
      </Button>
      <Button
        size="sm"
        variant="ghost"
        disabled={busy}
        onClick={() =>
          void run("Could not decline the proposal", () =>
            api.requests.answerProposal(proposal.proposalId, { decision: "dismiss" }),
          )
        }
      >
        Not now
      </Button>
      <Button variant="ghost" size="sm" asChild>
        <Link to="/">Open in Home</Link>
      </Button>
    </RowFrame>
  );
}
