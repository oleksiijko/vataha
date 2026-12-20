import type { Task } from "@shared/contracts";
import { type PullFeedback, type PullReply, replyBodySchema } from "@shared/pull-feedback";
import { REVISION_CONFLICT } from "@shared/revision";
import { useQueryClient } from "@tanstack/react-query";
import { ExternalLinkIcon } from "lucide-react";
import { useId, useRef, useState } from "react";
import { toast } from "sonner";
import { ApiError, api } from "@/lib/api";
import { reloadAfterConflict, STATE_KEY } from "@/lib/data";
import { describeFailure, type Failure } from "@/lib/failure";
import { useGuardedAction } from "@/lib/guarded-action";
import { Button } from "@/ui/button";
import { CopyButton } from "@/ui/copy-button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/ui/dialog";
import { FailureMessage } from "@/ui/failure";
import { Textarea } from "@/ui/textarea";

interface PullReplyProps {
  task: Task;
  feedback: PullFeedback;
  threadId: number;
  url: string;
  changed: boolean;
  refreshing: boolean;
  readError: Failure | null;
  refresh: () => void;
  onClose: () => void;
}

export function PullReplyDialog({
  task,
  feedback,
  threadId,
  url,
  changed,
  refreshing,
  readError,
  refresh,
  onClose,
}: PullReplyProps) {
  const client = useQueryClient();
  const guard = useGuardedAction();
  const [text, setText] = useState("");
  const [preview, setPreview] = useState<PullReply | null>(null);
  const [failure, setFailure] = useState<Failure | null>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const id = useId();
  const thread = feedback.entries.filter(
    (item) => item.kind === "inline" && (item.replyTo ?? item.id) === threadId,
  );
  const root = thread.find((item) => item.id === threadId);
  const body = replyBodySchema.safeParse(text);
  const validation = body.success ? undefined : body.error.issues[0]?.message;
  const stale =
    preview &&
    (task.revision !== preview.expectedRevision ||
      feedback.headSha !== preview.headSha ||
      root?.threadHash !== preview.threadHash);
  const blocked = changed
    ? "The linked task or pull request changed. Copy your reply and reopen feedback."
    : !root?.threadHash
      ? "The complete thread is unavailable. Check it on GitHub."
      : stale
        ? "The task changed. Review your reply again."
        : undefined;
  const error = readError ?? failure;
  function review() {
    if (!root?.threadHash || !body.success || changed || refreshing || error) return;
    setPreview({
      repo: feedback.repo,
      number: feedback.number,
      headSha: feedback.headSha,
      commentId: threadId,
      threadHash: root.threadHash,
      expectedRevision: task.revision,
      body: body.data,
    });
  }
  function post() {
    if (!preview || blocked || error || refreshing || guard.isRunning()) return;
    void guard.run(
      async () => {
        const result = await api.tasks.replyToReview(task.id, preview);
        toast.success("Reply posted on GitHub", {
          action: (
            <a
              className="underline"
              href={`${url}#discussion_r${result.id}`}
              target="_blank"
              rel="noreferrer"
            >
              View reply
            </a>
          ),
        });
        onClose();
        refresh();
      },
      async (cause) => {
        // A lost connection can mean the post succeeded but its acknowledgment was lost.
        setFailure(
          cause instanceof ApiError &&
            (cause.status === 502 || (cause.status >= 400 && cause.status < 500))
            ? describeFailure(cause)
            : {
                message:
                  "Vataha could not confirm publication. Check the thread on GitHub before posting again.",
                details: null,
              },
        );
        if (cause instanceof ApiError && cause.message === REVISION_CONFLICT) {
          await reloadAfterConflict(cause, client, { queryKey: STATE_KEY });
        }
      },
    );
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !guard.isRunning()) onClose();
      }}
    >
      <DialogContent
        className="flex max-w-xl flex-col gap-3 overflow-hidden"
        showCloseButton={!guard.busy}
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          field.current?.focus();
        }}
      >
        <DialogHeader>
          <DialogTitle>{preview ? "Preview GitHub reply" : "Reply on GitHub"}</DialogTitle>
          <DialogDescription className="flex flex-wrap items-center gap-2 text-meta">
            <a
              href={`${url}#discussion_r${threadId}`}
              className="inline-flex min-w-0 items-center gap-1 hover:underline"
              target="_blank"
              rel="noreferrer"
            >
              <span className="truncate">
                {feedback.repo}#{feedback.number}
              </span>
              <ExternalLinkIcon className="size-3 shrink-0" aria-hidden />
            </a>
            <code title={feedback.headSha}>{feedback.headSha.slice(0, 8)}</code>
          </DialogDescription>
        </DialogHeader>
        <div className="min-h-0 space-y-3 overflow-y-auto overscroll-contain p-1">
          {root && (
            <section
              aria-label="GitHub thread"
              className="overflow-hidden rounded-lg border border-border"
            >
              <h3 className="bg-surface-2 px-3 py-2 font-mono text-mono">{root.location}</h3>
              <ol className="max-h-[28dvh] divide-y divide-border overflow-y-auto">
                {thread.map((comment) => (
                  <li className="px-3 py-2" key={comment.id}>
                    <bdi className="font-medium">{comment.title}</bdi>
                    <p dir="auto" className="whitespace-pre-wrap">
                      {comment.body}
                    </p>
                  </li>
                ))}
              </ol>
            </section>
          )}
          <div className="grid gap-1.5">
            <div className="flex items-center justify-between gap-2">
              {preview ? (
                <h3 className="font-medium">Your reply</h3>
              ) : (
                <label htmlFor={id} className="font-medium">
                  Your reply
                </label>
              )}
              {text && <CopyButton label="Copy reply" text={preview?.body ?? text} />}
            </div>
            {preview ? (
              <pre
                dir="auto"
                className="max-h-[30dvh] overflow-y-auto rounded-md bg-surface-2 p-3 font-mono text-mono whitespace-pre-wrap"
              >
                {preview.body}
              </pre>
            ) : (
              <Textarea
                ref={field}
                className="min-h-24 max-h-[30dvh]"
                id={id}
                value={text}
                onChange={(event) => setText(event.target.value)}
                placeholder="Write a reply to this thread…"
                aria-invalid={Boolean(text && validation)}
                aria-describedby={text && validation ? `${id}-error` : undefined}
              />
            )}
            {text && validation && (
              <p id={`${id}-error`} role="alert" className="text-danger-foreground">
                {validation}
              </p>
            )}
          </div>
          {blocked && (
            <p role="alert" className="text-danger-foreground">
              {blocked}
            </p>
          )}
          {error && (
            <div role="alert" className="rounded-md bg-danger-tint p-2 text-danger-foreground">
              <FailureMessage failure={error} commands={false} />
            </div>
          )}
        </div>
        <DialogFooter>
          <Button
            size="lg"
            variant="ghost"
            className="mr-auto"
            disabled={guard.busy}
            onClick={onClose}
          >
            Cancel
          </Button>
          {preview && (
            <Button
              size="lg"
              variant="outline"
              disabled={guard.busy}
              onClick={() => setPreview(null)}
            >
              Edit
            </Button>
          )}
          {(error || !root?.threadHash) && !changed ? (
            <Button
              size="lg"
              disabled={refreshing}
              onClick={() => {
                setPreview(null);
                setFailure(null);
                refresh();
              }}
            >
              Refresh thread
            </Button>
          ) : preview ? (
            <Button
              key="post"
              size="lg"
              disabled={guard.busy || refreshing || Boolean(blocked)}
              onClick={(event) => {
                // With a multiline draft this can land directly under the preview button.
                if (event.detail <= 1) post();
              }}
            >
              {guard.busy ? "Posting…" : "Post on GitHub"}
            </Button>
          ) : (
            <Button
              key="preview"
              size="lg"
              disabled={refreshing || Boolean(blocked)}
              disabledReason={validation}
              onClick={review}
            >
              {refreshing ? "Refreshing…" : "Preview reply"}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
