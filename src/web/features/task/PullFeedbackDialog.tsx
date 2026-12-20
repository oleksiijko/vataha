import { type PullRequest, sendMessageSchema, type Task } from "@shared/contracts";
import { MESSAGE_MAX } from "@shared/limits";
import type { FeedbackEntry } from "@shared/pull-feedback";
import { pullFeedbackMessage } from "@shared/review";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ExternalLinkIcon, RefreshCwIcon, ReplyIcon } from "lucide-react";
import { useId, useState } from "react";
import { toast } from "sonner";
import { api } from "@/lib/api";
import { reloadAfterConflict, STATE_KEY } from "@/lib/data";
import { describeFailure, type Failure } from "@/lib/failure";
import { useGuardedAction } from "@/lib/guarded-action";
import { Badge } from "@/ui/badge";
import { Button } from "@/ui/button";
import { Checkbox } from "@/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/ui/dialog";
import { FailureMessage } from "@/ui/failure";
import { IconButton } from "@/ui/icon-button";
import { Input } from "@/ui/input";
import { Skeleton } from "@/ui/skeleton";
import { Textarea } from "@/ui/textarea";
import { PullReplyDialog } from "./PullReplyDialog";
import { messageSendReason, useSavedMessages } from "./saved-messages";

interface PullFeedbackProps {
  task: Task;
  pull: PullRequest;
  agentName: string | null | undefined;
  onClose: () => void;
}

export function PullFeedbackDialog({ task, pull, agentName, onClose }: PullFeedbackProps) {
  const instructionId = useId();
  const client = useQueryClient();
  const guard = useGuardedAction();
  const saved = useSavedMessages(task.id);
  const [opened] = useState(pull);
  const [threadId, setThreadId] = useState<number | null>(null);
  const [filter, setFilter] = useState("");
  const [selected, setSelected] = useState(new Set<FeedbackEntry>());
  const [instruction, setInstruction] = useState(
    "Investigate this feedback. Fix confirmed problems and run the relevant tests. Do not push changes.",
  );
  const [preview, setPreview] = useState<number | null>(null);
  const [failure, setFailure] = useState<Failure | null>(null);
  const changed =
    task.archivedAt !== null ||
    opened.url !== pull.url ||
    opened.repo !== pull.repo ||
    opened.number !== pull.number;
  // Freeze the snapshot while the user reviews it. Nothing from GitHub goes into the task draft.
  const query = useQuery({
    queryKey: ["pull-feedback", task.id, opened.repo, opened.number],
    queryFn: ({ signal }) => api.tasks.pullFeedback(task.id, signal),
    enabled: !changed,
    gcTime: 0,
    staleTime: Infinity,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
  const feedback = query.data;
  const mismatch =
    changed || (feedback && (feedback.repo !== pull.repo || feedback.number !== pull.number));
  const entries = feedback?.entries ?? [];
  const roots = new Set(
    entries.filter((item) => item.kind === "inline" && item.threadHash).map((item) => item.id),
  );
  const term = filter.trim().toLowerCase();
  const matches = term
    ? entries.filter((item) =>
        [item.title, item.location, item.state?.replaceAll("_", " "), item.body].some((value) =>
          value?.toLowerCase().includes(term),
        ),
      )
    : entries;
  const checks = matches.filter(isCheck);
  const comments = matches
    .filter((item) => !isCheck(item))
    .sort((a, b) => (b.at ?? "").localeCompare(a.at ?? ""));
  const picked = entries.filter((entry) => selected.has(entry));
  const text =
    preview !== null && feedback ? pullFeedbackMessage(feedback, picked, instruction) : "";
  const parsed = sendMessageSchema.safeParse({ text });
  const invalid = !instruction.trim()
    ? "Write an instruction for the agent."
    : text.length > MESSAGE_MAX
      ? "This message is too long. Choose fewer items or shorten your instructions."
      : !parsed.success
        ? (parsed.error.issues[0]?.message ?? "Choose fewer items.")
        : undefined;
  const stale = preview !== null && preview !== task.revision;
  const blocked = stale ? "The task changed. Go back and preview the message again." : invalid;
  const url = `https://github.com/${opened.repo}/pull/${opened.number}`;

  function refresh() {
    setSelected(new Set());
    setFailure(null);
    void query.refetch();
  }
  function submit(save: boolean) {
    if (
      guard.isRunning() ||
      mismatch ||
      blocked ||
      !parsed.success ||
      preview === null ||
      !picked.length
    )
      return;
    void guard.run(
      async () => {
        setFailure(null);
        if (save) {
          if (
            !saved.data ||
            !(await saved.write({
              action: "add",
              text: parsed.data.text,
              expectedRevision: saved.data.revision,
            }))
          )
            return;
        } else {
          if (messageSendReason(task)) return;
          await api.tasks.send(task.id, { ...parsed.data, expectedRevision: preview });
        }
        toast(save ? "PR feedback saved for later" : "PR feedback sent to the task");
        onClose();
      },
      async (error) => {
        setFailure(describeFailure(error));
        await reloadAfterConflict(error, client, { queryKey: STATE_KEY });
      },
    );
  }
  const error = query.error ? describeFailure(query.error) : null;
  const actionFailure = failure ?? saved.failure;
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !guard.isRunning()) onClose();
      }}
    >
      <DialogContent
        className="flex max-w-2xl flex-col gap-3 overflow-hidden"
        showCloseButton={!guard.busy}
        onOpenAutoFocus={(event) => {
          // While loading, the only button is Close. Focusing it opens a tooltip that consumes Escape.
          if (event.target instanceof HTMLElement) {
            event.preventDefault();
            event.target.focus();
          }
        }}
      >
        <DialogHeader>
          <DialogTitle>{preview === null ? "PR feedback & checks" : "Preview message"}</DialogTitle>
          <DialogDescription className="flex min-w-0 flex-wrap items-center gap-x-2 text-meta">
            <a
              className="inline-flex min-w-0 items-center gap-1 underline-offset-2 hover:underline"
              href={url}
              target="_blank"
              rel="noreferrer"
            >
              <span className="truncate">
                {opened.repo}#{opened.number}
              </span>
              <ExternalLinkIcon className="size-3 shrink-0" aria-hidden />
            </a>
            {feedback && <code title={feedback.headSha}>{feedback.headSha.slice(0, 8)}</code>}
          </DialogDescription>
        </DialogHeader>
        {mismatch ? (
          <p role="alert">
            This task or its pull request changed. Close this window and open the task again.
          </p>
        ) : error ? (
          <div role="alert" className="grid gap-3">
            <FailureMessage failure={error} commands={false} />
            <Button variant="outline" onClick={refresh} disabled={query.isFetching}>
              Try again
            </Button>
          </div>
        ) : query.isFetching || !feedback ? (
          <div role="status" className="grid gap-3">
            <span>Reading GitHub…</span>
            <Skeleton className="h-16" />
            <Skeleton className="h-24" />
          </div>
        ) : preview === null ? (
          <>
            {entries.length > 0 && (
              <Input
                type="search"
                placeholder="Filter by check, author, file or text"
                aria-label="Filter feedback and checks"
                value={filter}
                onChange={(event) => setFilter(event.target.value)}
              />
            )}
            <div className="min-h-0 space-y-4 overflow-y-auto overscroll-contain p-1">
              {entries.length > 0 && !matches.length && (
                <p role="status">No matches. Try another filter.</p>
              )}
              {feedback.warnings.map((warning) => (
                <p key={warning} role="alert" className="text-warning-foreground">
                  {warning}
                </p>
              ))}
              {!entries.length && !feedback.warnings.length && (
                <p role="status">No feedback or checks yet.</p>
              )}
              {[
                { title: "Checks", list: checks },
                { title: "Reviews & discussion", list: comments },
              ].map(
                ({ title, list }) =>
                  list.length > 0 && (
                    <section key={title} aria-label={title}>
                      <h3 className="mb-1.5 text-label text-muted-foreground">
                        {title} · {list.length}
                      </h3>
                      <ul className="divide-y divide-border overflow-hidden rounded-lg border border-border">
                        {list.map((item) => (
                          <FeedbackRow
                            key={`${item.kind}-${item.id}`}
                            item={item}
                            url={url}
                            checked={selected.has(item)}
                            onReply={
                              item.kind === "inline" && roots.has(item.replyTo ?? item.id)
                                ? () => setThreadId(item.replyTo ?? item.id)
                                : undefined
                            }
                            toggle={(checked) =>
                              setSelected((current) => {
                                const next = new Set(current);
                                if (checked) next.add(item);
                                else next.delete(item);
                                return next;
                              })
                            }
                          />
                        ))}
                      </ul>
                    </section>
                  ),
              )}
            </div>
            <DialogFooter className="items-center">
              <Button variant="ghost" size="sm" className="mr-auto" onClick={refresh}>
                <RefreshCwIcon />
                Refresh
              </Button>
              {entries.length > 0 && (
                <Button
                  size="lg"
                  disabledReason={
                    !picked.length ? "Select feedback or checks to include." : undefined
                  }
                  onClick={() => {
                    setPreview(task.revision);
                    setFailure(null);
                  }}
                >
                  Preview message{picked.length > 0 && ` (${picked.length})`}
                </Button>
              )}
            </DialogFooter>
          </>
        ) : (
          <>
            <div className="grid min-h-0 grid-cols-1 gap-3 overflow-y-auto p-1">
              <label htmlFor={instructionId} className="grid gap-1.5">
                <span className="font-medium">Instructions for {agentName ?? "the agent"}</span>
                <Textarea
                  id={instructionId}
                  value={instruction}
                  disabled={guard.busy}
                  onChange={(event) => setInstruction(event.target.value)}
                />
              </label>
              <div className="grid gap-1.5">
                <h3 className="text-label text-muted-foreground">Message to the task</h3>
                <pre className="rounded-md bg-surface-2 p-3 font-mono text-mono whitespace-pre-wrap break-words">
                  {text}
                </pre>
              </div>
              {blocked && (
                <p role="alert" className="text-danger-foreground">
                  {blocked}
                </p>
              )}
              {actionFailure && (
                <div role="alert">
                  <FailureMessage failure={actionFailure} />
                </div>
              )}
              {saved.error && (
                <p role="alert">
                  Saved messages could not be read.{" "}
                  <Button variant="link" onClick={() => void saved.refetch()}>
                    Try again
                  </Button>
                </p>
              )}
            </div>
            <DialogFooter>
              <Button
                size="lg"
                className="mr-auto"
                variant="ghost"
                onClick={() => setPreview(null)}
                disabled={guard.busy}
              >
                Back
              </Button>
              <Button
                size="lg"
                variant="outline"
                onClick={() => submit(true)}
                disabled={guard.busy}
                disabledReason={
                  blocked ?? (!saved.data ? "Saved messages unavailable." : undefined)
                }
              >
                Save for later
              </Button>
              <Button
                size="lg"
                onClick={() => submit(false)}
                disabled={guard.busy}
                disabledReason={blocked ?? messageSendReason(task) ?? undefined}
              >
                Send to agent
              </Button>
            </DialogFooter>
          </>
        )}
      </DialogContent>
      {threadId !== null && feedback && (
        <PullReplyDialog
          task={task}
          feedback={feedback}
          threadId={threadId}
          url={url}
          changed={Boolean(mismatch)}
          refreshing={query.isFetching}
          readError={error}
          refresh={refresh}
          onClose={() => setThreadId(null)}
        />
      )}
    </Dialog>
  );
}

function isCheck(item: FeedbackEntry) {
  return item.kind === "check" || item.kind === "status";
}

interface RowProps {
  item: FeedbackEntry;
  url: string;
  checked: boolean;
  onReply?: () => void;
  toggle: (checked: boolean) => void;
}
function FeedbackRow({ item, url, checked, toggle, onReply }: RowProps) {
  const id = useId();
  const state = item.state;
  const tone =
    state &&
    ["failure", "error", "timed_out", "changes_requested", "action_required"].includes(state)
      ? "danger"
      : state === "approved" || state === "success"
        ? "success"
        : state && ["pending", "in_progress", "queued"].includes(state)
          ? "warning"
          : "outline";
  const href =
    item.kind === "inline"
      ? `${url}#discussion_r${item.id}`
      : item.kind === "review"
        ? `${url}#pullrequestreview-${item.id}`
        : item.kind === "comment"
          ? `${url}#issuecomment-${item.id}`
          : `${url}/checks`;
  const label = [item.title, item.location, state?.replaceAll("_", " ")]
    .filter(Boolean)
    .join(" · ");
  return (
    <li className="flex min-w-0 items-start gap-2 pr-2 hover:bg-accent has-[[data-state=checked]]:bg-accent">
      <label
        htmlFor={id}
        className="flex min-w-0 flex-1 cursor-pointer items-start gap-2.5 px-3 py-2.5"
      >
        <Checkbox
          id={id}
          className="mt-0.5"
          aria-label={`Include ${label}`}
          checked={checked}
          onCheckedChange={(next) => toggle(next === true)}
        />
        <span className="grid min-w-0 gap-1">
          <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <bdi className="font-medium">{item.title}</bdi>
            {state && (
              <Badge variant={tone} className="h-auto max-w-full whitespace-normal capitalize">
                {state.replaceAll("_", " ")}
              </Badge>
            )}
            {item.location && (
              <code className="text-mono text-muted-foreground">{item.location}</code>
            )}
            {item.at && (
              <time className="text-meta text-muted-foreground" dateTime={item.at}>
                {new Date(item.at).toLocaleDateString()}
              </time>
            )}
          </span>
          {item.body && (
            <span className="whitespace-pre-wrap" dir="auto">
              {item.body}
            </span>
          )}
        </span>
      </label>
      {onReply && (
        <IconButton className="mt-1.5" label={`Reply to ${label} on GitHub`} onClick={onReply}>
          <ReplyIcon aria-hidden />
        </IconButton>
      )}
      <a
        aria-label={`Open ${label} on GitHub`}
        title="Open on GitHub"
        className="mt-1.5 rounded-md p-2 text-muted-foreground hover:bg-surface hover:text-foreground"
        href={href}
        target="_blank"
        rel="noreferrer"
      >
        <ExternalLinkIcon className="size-3.5" aria-hidden />
      </a>
    </li>
  );
}
