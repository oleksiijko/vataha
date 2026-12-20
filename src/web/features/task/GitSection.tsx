import type { PullRequest, Task } from "@shared/contracts";
import { ExternalLinkIcon, RefreshCwIcon } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { toast } from "sonner";
import { api } from "@/lib/api";
import { applyLocally } from "@/lib/data";
import { describeFailure, type Failure } from "@/lib/failure";
import { divergedSentence, type GitAction, gitActions, gitNote, gitStatusLine } from "@/lib/git";
import { useKeepFocus } from "@/lib/keep-focus";
import { cn } from "@/lib/utils";
import { Badge } from "@/ui/badge";
import { Button } from "@/ui/button";
import { FailureMessage } from "@/ui/failure";
import { GitStateIcon } from "@/ui/git";
import { IconButton } from "@/ui/icon-button";
import { InlineCode } from "@/ui/inline-code";
import { Truncated } from "@/ui/layout";
import type { TaskActions } from "./actions";

const LABEL: Record<GitAction, string> = {
  commit: "Commit",
  push: "Push",
  pullRequest: "Open pull request",
  markDone: "Mark done",
};
const BUSY: Partial<Record<GitAction, string>> = {
  commit: "Asking…",
  push: "Pushing…",
  markDone: "Marking done…",
};

const FAILED: Record<"commit" | "push" | "refresh", string> = {
  commit: "Could not ask the agent to commit",
  push: "Could not push",
  refresh: "Could not read git",
};

const PR_BADGE: Record<PullRequest["state"], "default" | "success" | "outline"> = {
  open: "default",
  merged: "success",
  closed: "outline",
};

/**
 * The task branch's git state in words and what can be done with it (docs/ARCHITECTURE.md,
 * section 21): Commit asks the agent, Push and the pull request are done by Vataha. A refusal
 * shows the core's sentence under the buttons.
 */
export function GitSection({
  task,
  actions,
  onOpenPullRequest,
  onOpenFeedback,
  changesFingerprint,
}: {
  task: Task;
  changesFingerprint?: string;
  actions: TaskActions;
  /** Opens the page's pull request dialog; `from` gets focus back while it is there. */
  onOpenPullRequest: (from: HTMLElement) => void;
  onOpenFeedback: () => void;
}) {
  const headingId = useId();
  const container = useRef<HTMLElement>(null);
  // A pressed button that goes (Push once pushed) leaves focus on the section, not the page.
  useKeepFocus(container);
  const [busy, setBusy] = useState<"commit" | "push" | "refresh" | null>(null);
  const [failure, setFailure] = useState<{ title: string; failure: Failure } | null>(null);
  const [githubProblem, setGithubProblem] = useState<string | null>(null);
  const [outcome, setOutcome] = useState("");
  // Whether a read came back: then no git state means no branch, not "not read yet".
  const [read, setRead] = useState(false);
  const lastAutomaticRead = useRef<string | null>(null);

  const run = async (kind: "commit" | "push" | "refresh", call: () => Promise<Task>) => {
    if (busy) return;
    setBusy(kind);
    setFailure(null);
    setOutcome("");
    try {
      applyLocally({ t: "task.updated", task: await call() });
      return true;
    } catch (error) {
      setFailure({ title: FAILED[kind], failure: describeFailure(error) });
      return false;
    } finally {
      setBusy(null);
    }
  };

  const commit = async () => {
    if (await run("commit", () => api.tasks.commit(task.id))) {
      toast("Asked the agent to commit");
    }
  };
  const push = async () => {
    if (await run("push", () => api.tasks.push(task.id))) setOutcome("Pushed.");
  };
  const refresh = async () => {
    if (busy) return;
    let problem: string | null = null;
    const ok = await run("refresh", async () => {
      const { github, ...next } = await api.tasks.refreshGit(task.id);
      problem = github;
      return next;
    });
    // The note is about the last read, whatever this one's outcome.
    setGithubProblem(ok ? problem : null);
    if (ok) {
      setRead(true);
      setOutcome("Git read again.");
    }
  };

  // Read on entry or changed files, deferring through an active write/read. Task frames
  // from the refresh itself must not trigger another refresh.
  // biome-ignore lint/correctness/useExhaustiveDependencies: refresh uses the current task; only a new fingerprint requests a read
  useEffect(() => {
    const key = JSON.stringify([task.id, changesFingerprint]);
    if (busy || lastAutomaticRead.current === key) return;
    lastAutomaticRead.current = key;
    void refresh();
  }, [task.id, changesFingerprint, busy]);

  const line = gitStatusLine(task);
  const git = task.git;
  const available = gitActions(task);
  const note = gitNote(task);
  const pr = task.pullRequest;
  const press: Record<GitAction, (button: HTMLElement) => void> = {
    commit: () => void commit(),
    push: () => void push(),
    pullRequest: onOpenPullRequest,
    markDone: () => void actions.markDone(),
  };
  const isBusy = (action: GitAction) =>
    action === "markDone" ? actions.busy === "done" : busy === action;
  const working = busy !== null || actions.busy === "done";

  return (
    <section
      ref={container}
      aria-labelledby={headingId}
      data-testid="git-section"
      data-git-state={git?.state ?? "unread"}
      className="rounded-md border border-border"
    >
      {/* A row for useKeepFocus: when a pressed button goes, focus lands here. */}
      <div data-focus-row="git" tabIndex={-1} className="flex flex-col gap-2 p-3 outline-none">
        <div className="flex items-center gap-2">
          <h3 id={headingId} className="text-label text-muted-foreground">
            Git
          </h3>
          <IconButton
            label="Read git again"
            size="icon-sm"
            className="ml-auto"
            disabledReason={
              busy === "refresh"
                ? "Reading…"
                : working
                  ? "Wait for the current git action to finish"
                  : undefined
            }
            onClick={() => void refresh()}
          >
            <RefreshCwIcon className={cn(busy === "refresh" && "motion-safe:animate-spin")} />
          </IconButton>
        </div>
        <p className="text-meta text-muted-foreground break-words" data-testid="git-counts">
          <span className="font-mono">{task.branch}</span>
          {git && (
            <>
              {" "}
              · {git.ahead ?? "…"} ahead{!git.pushed ? " of base" : ""} · {git.behind} behind ·{" "}
              {git.untracked === undefined ? "…" : git.uncommitted - git.untracked} uncommitted ·{" "}
              {git.untracked ?? "…"} untracked
            </>
          )}
        </p>
        <p
          data-testid="git-status"
          className={cn(
            "flex items-center gap-1.5 text-ui",
            git?.state === "diverged" && "text-warning-foreground",
          )}
        >
          {git && <GitStateIcon state={git.state} className="size-4" />}
          {line ?? (
            <span className="text-muted-foreground">
              {read ? "No branch to read" : "Not read yet"}
            </span>
          )}
        </p>
        {git?.state === "diverged" && (
          <p data-testid="git-diverged" className="text-ui break-words">
            <InlineCode text={divergedSentence(task)} copy />
          </p>
        )}
        {pr && (
          // The status line already names a PR state; otherwise the row says it.
          <PullRequestRow pullRequest={pr} showState={!git?.state.startsWith("pr_")} />
        )}
        {pr?.provider === "github" &&
          (pr.host ?? new URL(pr.url).host) === "github.com" &&
          task.archivedAt === null && (
            <Button variant="outline" size="sm" className="self-start" onClick={onOpenFeedback}>
              PR feedback & checks
            </Button>
          )}
        {note && <p className="text-meta text-muted-foreground">{note}</p>}
        {available.length > 0 && (
          <div className="flex flex-wrap items-center gap-2 pt-1">
            {available.map((action, index) => (
              <Button
                key={action}
                size="sm"
                // The header's Mark done is the primary one; here it is a second way.
                variant={index === 0 && action !== "markDone" ? "default" : "outline"}
                data-git-action={action}
                // Not `disabled`: that would drop keyboard focus to the page mid-action.
                aria-disabled={working || undefined}
                onClick={(event) => {
                  if (!working) press[action](event.currentTarget);
                }}
              >
                {(isBusy(action) && BUSY[action]) ||
                  (action === "pullRequest" && task.git?.remote?.provider === "gitlab"
                    ? "Open merge request"
                    : LABEL[action])}
              </Button>
            ))}
          </div>
        )}
        {failure && (
          <div
            role="alert"
            data-testid="git-error"
            className="rounded-md bg-danger-tint px-3 py-2 text-ui text-danger-foreground"
          >
            <p className="font-medium">{failure.title}</p>
            <FailureMessage failure={failure.failure} commands />
          </div>
        )}
        {githubProblem && (
          <p role="status" className="text-meta text-warning-foreground">
            Git host could not be read: <InlineCode text={githubProblem} />
          </p>
        )}
        <p role="status" className="sr-only">
          {outcome}
        </p>
      </div>
    </section>
  );
}

function PullRequestRow({
  pullRequest: pr,
  showState,
}: {
  pullRequest: PullRequest;
  showState: boolean;
}) {
  return (
    <div className="flex min-w-0 items-center gap-2 text-ui">
      <a
        href={pr.url}
        target="_blank"
        rel="noreferrer"
        data-testid="git-pull-request-link"
        className="flex min-w-0 items-center gap-1.5 underline-offset-2 hover:underline"
      >
        <span className="shrink-0 font-medium">#{pr.number}</span>
        <Truncated className="min-w-0">{pr.title}</Truncated>
        <ExternalLinkIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
        <span className="sr-only">(opens {pr.host ?? new URL(pr.url).host})</span>
      </a>
      {showState && (
        <Badge variant={PR_BADGE[pr.state]} className="ml-auto">
          {pr.state === "open" ? "Open" : pr.state === "merged" ? "Merged" : "Closed"}
        </Badge>
      )}
    </div>
  );
}
