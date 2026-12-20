import {
  newPullRequestSchema,
  type PullRequest,
  type PullRequestDraft,
  type Task,
} from "@shared/contracts";
import { HOSTING_TARGET_CHANGED } from "@shared/git-hosting";
import { REVISION_CONFLICT } from "@shared/revision";
import { useQuery } from "@tanstack/react-query";
import { ExternalLinkIcon } from "lucide-react";
import type * as React from "react";
import { useEffect, useRef, useState } from "react";
import { Link } from "react-router";
import { settingsHref } from "@/features/settings/sections";
import { ApiError, api } from "@/lib/api";
import { applyLocally } from "@/lib/data";
import { describeFailure, type Failure } from "@/lib/failure";
import { type FieldErrors, fieldErrorsFromApi, fieldErrorsFromIssues } from "@/lib/field-errors";
import { useGuardedAction } from "@/lib/guarded-action";
import { Button } from "@/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/ui/dialog";
import { FailureMessage } from "@/ui/failure";
import { Field, fieldControlProps } from "@/ui/field";
import { Input } from "@/ui/input";
import { Skeleton } from "@/ui/skeleton";
import { Textarea } from "@/ui/textarea";

type PullRequestDialogProps = {
  task: Task;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The button that opened it; when it is gone (a PR is open now), the Git section. */
  opener: HTMLElement | null;
};

/**
 * Opens a pull request on the Git host: title, body and base start from the core's draft and can be
 * edited. The core checks the reviewed target and task revision before pushing and opening.
 */
export function PullRequestDialog({ task, open, onOpenChange, opener }: PullRequestDialogProps) {
  const [running, setRunning] = useState(false);
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        // A push or a pull request in flight finishes whatever the dialog does.
        if (!running) onOpenChange(next);
      }}
    >
      <DialogContent
        className="max-w-lg"
        data-testid="pull-request-dialog"
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          const back = opener?.isConnected
            ? opener
            : document.querySelector<HTMLElement>("[data-testid=git-section] [data-focus-row]");
          back?.focus();
        }}
      >
        <DialogHeader>
          <DialogTitle>
            Open a {task.git?.remote?.provider === "gitlab" ? "merge" : "pull"} request
          </DialogTitle>
          <DialogDescription>
            On {task.git?.remote?.host ?? "the Git host"}, from{" "}
            <span className="font-mono text-mono">{task.branch}</span>.
          </DialogDescription>
        </DialogHeader>
        {/* Unmounted on close: the next open reads the draft again. */}
        {open && (
          <PullRequestBody task={task} onRunning={setRunning} onClose={() => onOpenChange(false)} />
        )}
      </DialogContent>
    </Dialog>
  );
}

function PullRequestBody({
  task,
  onRunning,
  onClose,
}: {
  task: Task;
  onRunning: (running: boolean) => void;
  onClose: () => void;
}) {
  const draft = useQuery({
    queryKey: ["task", task.id, "pull-request-draft"],
    queryFn: ({ signal }) => api.tasks.pullRequestDraft(task.id, signal),
    refetchOnMount: "always",
    gcTime: 0,
  });

  if (draft.isLoading) {
    return (
      <div role="status" aria-label="Preparing the pull request" className="grid gap-4">
        <Skeleton className="h-8 w-full" />
        <Skeleton className="h-24 w-full" />
        <Skeleton className="h-8 w-1/2" />
      </div>
    );
  }
  // A later read (a reconnect, focus) never replaces a form already shown: it keeps the data.
  if (!draft.data) {
    if (task.archivedAt !== null) return <Archived onClose={onClose} />;
    return (
      <div className="grid gap-3">
        <div role="alert" className="text-ui text-danger-foreground">
          <p className="font-medium">The pull request could not be prepared</p>
          <FailureMessage failure={describeFailure(draft.error)} commands />
        </div>
        <DialogFooter>
          <Button variant="ghost" size="lg" asChild>
            <Link to={settingsHref("github")} onClick={onClose}>
              Git hosting settings
            </Link>
          </Button>
          {/* Focus left the loading skeleton on the close button; the next step is here. */}
          <Button size="lg" autoFocus onClick={() => void draft.refetch()}>
            Try again
          </Button>
        </DialogFooter>
      </div>
    );
  }
  return <PullRequestForm task={task} draft={draft.data} onRunning={onRunning} onClose={onClose} />;
}

const FIELDS = ["title", "body", "base"] as const;
const SUBMIT_ID = "pull-request-submit";
type PullRequestField = (typeof FIELDS)[number];

const CONTROL_ID: Record<PullRequestField, string> = {
  title: "pull-request-title",
  body: "pull-request-body",
  base: "pull-request-base",
};

const REWRITE: Partial<Record<PullRequestField, string>> = {
  base: "Name a branch on the Git host, such as main.",
};

/**
 * The core's refusals about the base branch belong under its field. The branch's own name is
 * left out of the match: `fix-base-url` says nothing about the base.
 */
const placeRefusal =
  (branch: string | null) =>
  (message: string): PullRequestField | null =>
    /\bbase\b|into itself/i.test(branch ? message.replaceAll(branch, "") : message) ? "base" : null;

/** Shown instead of the form once the task is archived: nothing of it goes to GitHub. */
function Archived({ onClose }: { onClose: () => void }) {
  return (
    <div className="grid gap-4" data-testid="pull-request-archived">
      <p className="text-ui">This task was archived, so no pull request opens for it.</p>
      <DialogFooter>
        {/* Focus was in the form, which is gone. */}
        <Button size="lg" autoFocus onClick={onClose}>
          Close
        </Button>
      </DialogFooter>
    </div>
  );
}

function PullRequestForm({
  task,
  draft,
  onRunning,
  onClose,
}: {
  task: Task;
  draft: PullRequestDraft;
  onRunning: (running: boolean) => void;
  onClose: () => void;
}) {
  const [values, setValues] = useState<Record<PullRequestField, string>>(draft);
  const [errors, setErrors] = useState<FieldErrors<PullRequestField>>({});
  const action = useGuardedAction();
  const { busy: running } = action;
  const [failure, setFailure] = useState<Failure | null>(null);
  const [baseline, setBaseline] = useState({ revision: task.revision, target: draft.target });
  const [conflict, setConflict] = useState(false);
  const [latest, setLatest] = useState<{ revision: number; target: string | undefined } | null>(
    null,
  );
  const [opened, setOpened] = useState<PullRequest | null>(null);
  // Focused once, when the opened view comes; a later render (a live frame) leaves focus be.
  const openedLink = useRef<HTMLAnchorElement>(null);
  useEffect(() => {
    if (opened) openedLink.current?.focus();
  }, [opened]);
  // Focused after the render that enables the fields again (they are disabled while running).
  const [focusTarget, setFocusTarget] = useState<{ id: string } | null>(null);
  useEffect(() => {
    if (focusTarget && !running) document.getElementById(focusTarget.id)?.focus();
  }, [focusTarget, running]);

  const change =
    (field: PullRequestField) =>
    (event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
      setValues((current) => ({ ...current, [field]: event.target.value }));
      setErrors((current) => ({ ...current, [field]: undefined, form: undefined }));
    };

  const showErrors = (next: FieldErrors<PullRequestField>) => {
    setErrors(next);
    const first = FIELDS.find((field) => next[field] !== undefined);
    // A new object each time, so the same field is focused again on a second refusal.
    if (first) setFocusTarget({ id: CONTROL_ID[first] });
  };

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (action.isRunning() || conflict) return;
    const parsed = newPullRequestSchema.safeParse({
      ...values,
      expectedRevision: baseline.revision,
      expectedTarget: baseline.target,
    });
    if (!parsed.success) {
      showErrors(fieldErrorsFromIssues(parsed.error.issues, FIELDS, REWRITE));
      return;
    }
    setErrors({});
    setFailure(null);
    onRunning(true);
    await action.run(
      async () => {
        const next = await api.tasks.openPullRequest(task.id, parsed.data);
        applyLocally({ t: "task.updated", task: next });
        setOpened(next.pullRequest);
      },
      async (error) => {
        const placed = fieldErrorsFromApi(error, FIELDS, placeRefusal(task.branch));
        if (placed.base || placed.title || placed.body) showErrors(placed);
        else {
          setFailure(describeFailure(error));
          setFocusTarget({ id: SUBMIT_ID });
        }
        if (
          error instanceof ApiError &&
          error.status === 409 &&
          [REVISION_CONFLICT, HOSTING_TARGET_CHANGED].includes(error.message)
        ) {
          setConflict(true);
          try {
            const refreshed = await api.tasks.refreshGit(task.id);
            applyLocally({ t: "task.updated", task: refreshed });
            const prepared = await api.tasks.pullRequestDraft(task.id);
            setLatest({ revision: refreshed.revision, target: prepared.target });
          } catch (reloadError) {
            setFailure(describeFailure(reloadError));
          }
        }
      },
    );
    onRunning(false);
  };

  if (opened) {
    return (
      <div className="grid gap-4" data-testid="pull-request-opened">
        <p id="pull-request-opened-text" className="text-ui">
          {opened.provider === "gitlab" ? "Merge" : "Pull"} request{" "}
          <span className="font-medium">#{opened.number}</span> is open on{" "}
          {opened.host ?? new URL(opened.url).host}.
        </p>
        <DialogFooter>
          <Button variant="ghost" size="lg" onClick={onClose}>
            Done
          </Button>
          {/* The next step after opening is to look at it; the form's button is gone. */}
          <Button size="lg" asChild>
            <a
              href={opened.url}
              target="_blank"
              rel="noreferrer"
              aria-describedby="pull-request-opened-text"
              ref={openedLink}
            >
              View on the Git host
              <ExternalLinkIcon aria-hidden />
            </a>
          </Button>
        </DialogFooter>
      </div>
    );
  }

  // Archived while open: a run already going finishes first and shows how it ended.
  if (task.archivedAt !== null && !running) return <Archived onClose={onClose} />;

  return (
    <form className="grid gap-4" onSubmit={submit} noValidate>
      <p className="break-all font-mono text-mono">{baseline.target}</p>
      <fieldset disabled={running} className="grid gap-4">
        <Field id={CONTROL_ID.title} label="Title" error={errors.title}>
          <Input
            {...fieldControlProps(CONTROL_ID.title, errors.title)}
            autoFocus
            autoComplete="off"
            value={values.title}
            onChange={change("title")}
          />
        </Field>
        <Field id={CONTROL_ID.body} label="Description" labelNote="optional" error={errors.body}>
          <Textarea
            {...fieldControlProps(CONTROL_ID.body, errors.body)}
            className="max-h-60"
            value={values.body}
            onChange={change("body")}
          />
        </Field>
        <Field
          id={CONTROL_ID.base}
          label="Merge into"
          hint={`Target repository: ${draft.target ?? task.git?.remote?.host ?? "origin"}`}
          error={errors.base}
        >
          <Input
            {...fieldControlProps(
              CONTROL_ID.base,
              errors.base,
              "The branch on the Git host this pull request merges into.",
            )}
            autoComplete="off"
            spellCheck={false}
            className="font-mono text-mono"
            value={values.base}
            onChange={change("base")}
          />
        </Field>
      </fieldset>
      {running && (
        <p role="status" className="text-ui">
          Pushing if needed and opening the request…
        </p>
      )}
      {failure && (
        <div role="alert" className="text-ui text-danger-foreground">
          <FailureMessage failure={failure} commands />
          <Link to={settingsHref("github")} onClick={onClose} className="underline">
            Git hosting settings
          </Link>
        </div>
      )}
      {conflict && (
        <div className="grid gap-2 text-ui">
          <p>
            Your draft is kept. Review the latest target before trying again:{" "}
            {latest?.target ?? "Close and reopen to reload."}
          </p>
          {latest && (
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                setBaseline(latest);
                setConflict(false);
                setFailure(null);
              }}
            >
              Use latest revision
            </Button>
          )}
        </div>
      )}
      <DialogFooter>
        <Button type="button" variant="ghost" size="lg" disabled={running} onClick={onClose}>
          Cancel
        </Button>
        <Button
          id={SUBMIT_ID}
          type="submit"
          size="lg"
          aria-disabled={running || conflict || undefined}
        >
          {running
            ? "Opening…"
            : task.git?.remote?.provider === "gitlab"
              ? "Open merge request"
              : "Open pull request"}
        </Button>
      </DialogFooter>
    </form>
  );
}
