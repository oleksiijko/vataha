import {
  newPullRequestSchema,
  type PullRequest,
  type PullRequestDraft,
  type Task,
} from "@shared/contracts";
import { useQuery } from "@tanstack/react-query";
import {
  CheckIcon,
  CircleAlertIcon,
  CircleIcon,
  ExternalLinkIcon,
  LoaderCircle,
} from "lucide-react";
import type * as React from "react";
import { useEffect, useRef, useState } from "react";
import { Link } from "react-router";
import { settingsHref } from "@/features/settings/sections";
import { api } from "@/lib/api";
import { applyLocally } from "@/lib/data";
import { describeFailure, type Failure } from "@/lib/failure";
import { type FieldErrors, fieldErrorsFromApi, fieldErrorsFromIssues } from "@/lib/field-errors";
import { cn } from "@/lib/utils";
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
 * Opens a pull request on GitHub: title, body and base start from the core's draft and can be
 * edited. Open runs the two steps in view — push the branch when origin lacks commits, then
 * open the pull request — and ends on its link.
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
          <DialogTitle>Open a pull request</DialogTitle>
          <DialogDescription>
            On GitHub, from <span className="font-mono text-mono">{task.branch}</span>.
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
              GitHub settings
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
  base: "Name a branch on GitHub, such as main.",
};

/**
 * The core's refusals about the base branch belong under its field. The branch's own name is
 * left out of the match: `fix-base-url` says nothing about the base.
 */
const placeRefusal =
  (branch: string | null) =>
  (message: string): PullRequestField | null =>
    /\bbase\b|into itself/i.test(branch ? message.replaceAll(branch, "") : message) ? "base" : null;

type StepState = "waiting" | "running" | "done" | "skipped" | "failed";
type Steps = { push: StepState; open: StepState };
type StepFailure = { step: keyof Steps; failure: Failure };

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
  const [steps, setSteps] = useState<Steps | null>(null);
  const [failure, setFailure] = useState<StepFailure | null>(null);
  const [opened, setOpened] = useState<PullRequest | null>(null);
  // Focused once, when the opened view comes; a later render (a live frame) leaves focus be.
  const openedLink = useRef<HTMLAnchorElement>(null);
  useEffect(() => {
    if (opened) openedLink.current?.focus();
  }, [opened]);
  // Focused after the render that enables the fields again (they are disabled while running).
  const [focusTarget, setFocusTarget] = useState<{ id: string } | null>(null);
  useEffect(() => {
    if (focusTarget) document.getElementById(focusTarget.id)?.focus();
  }, [focusTarget]);
  const running = steps !== null && Object.values(steps).includes("running");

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
    if (running) return;
    const parsed = newPullRequestSchema.safeParse(values);
    if (!parsed.success) {
      showErrors(fieldErrorsFromIssues(parsed.error.issues, FIELDS, REWRITE));
      return;
    }
    setErrors({});
    setFailure(null);
    onRunning(true);
    // Origin lacks commits: push first, in view. Otherwise the step is already done.
    const needsPush = (task.git?.unpushed ?? 0) > 0;
    let current: Steps = { push: needsPush ? "running" : "skipped", open: "waiting" };
    setSteps(current);
    try {
      if (needsPush) {
        applyLocally({ t: "task.updated", task: await api.tasks.push(task.id) });
        current = { ...current, push: "done" };
      }
      current = { ...current, open: "running" };
      setSteps(current);
      const next = await api.tasks.openPullRequest(task.id, parsed.data);
      applyLocally({ t: "task.updated", task: next });
      setSteps({ ...current, open: "done" });
      setOpened(next.pullRequest);
    } catch (error) {
      const step: keyof Steps = current.push === "running" ? "push" : "open";
      setSteps(
        step === "push" ? { push: "failed", open: "waiting" } : { ...current, open: "failed" },
      );
      // Only the open step's refusals are about the fields; a push refusal is about the branch.
      const placed =
        step === "open" ? fieldErrorsFromApi(error, FIELDS, placeRefusal(task.branch)) : {};
      if (placed.base || placed.title || placed.body) showErrors(placed);
      else {
        setFailure({ step, failure: describeFailure(error) });
        setFocusTarget({ id: SUBMIT_ID });
      }
    } finally {
      onRunning(false);
    }
  };

  if (opened) {
    return (
      <div className="grid gap-4" data-testid="pull-request-opened">
        <StepList steps={steps} />
        <p id="pull-request-opened-text" className="text-ui">
          Pull request <span className="font-medium">#{opened.number}</span> is open on GitHub.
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
              View on GitHub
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
          hint="The branch on GitHub this pull request merges into."
          error={errors.base}
        >
          <Input
            {...fieldControlProps(
              CONTROL_ID.base,
              errors.base,
              "The branch on GitHub this pull request merges into.",
            )}
            autoComplete="off"
            spellCheck={false}
            className="font-mono text-mono"
            value={values.base}
            onChange={change("base")}
          />
        </Field>
      </fieldset>
      {steps && <StepList steps={steps} failure={failure} onClose={onClose} />}
      <DialogFooter>
        <Button type="button" variant="ghost" size="lg" disabled={running} onClick={onClose}>
          Cancel
        </Button>
        <Button id={SUBMIT_ID} type="submit" size="lg" aria-disabled={running || undefined}>
          {running ? "Opening…" : steps ? "Try again" : "Open pull request"}
        </Button>
      </DialogFooter>
    </form>
  );
}

const STEP_LABEL: Record<keyof Steps, string> = {
  push: "Push the branch",
  open: "Open the pull request",
};

const STATE_WORDS: Record<Exclude<StepState, "skipped">, string> = {
  waiting: "waiting",
  running: "in progress",
  done: "done",
  failed: "failed",
};

/**
 * The two steps with their state; the running one is announced, and a refusal shows under the
 * step it stopped, its commands as code. GitHub's refusals link to the GitHub settings.
 */
function StepList({
  steps,
  failure = null,
  onClose,
}: {
  steps: Steps | null;
  failure?: StepFailure | null;
  onClose?: () => void;
}) {
  if (!steps) return null;
  const order = ["push", "open"] as const;
  const current = order.find((step) => steps[step] === "running");
  return (
    <div className="grid gap-1.5">
      <ol aria-label="Progress" className="grid gap-1.5" data-testid="pull-request-steps">
        {order.map((step) => {
          const state = steps[step];
          return (
            <li
              key={step}
              data-step={step}
              data-state={state}
              className={cn(
                "grid gap-1 text-ui",
                state === "waiting" && "text-muted-foreground",
                state === "failed" && "text-danger-foreground",
              )}
            >
              <div className="flex items-center gap-2">
                <StepIcon state={state} />
                <span>{STEP_LABEL[step]}</span>
                {state === "skipped" ? (
                  <span className="text-meta text-muted-foreground">· already on GitHub</span>
                ) : (
                  <span className="sr-only">: {STATE_WORDS[state]}</span>
                )}
              </div>
              {failure?.step === step && (
                <div role="alert" className="grid gap-1 pl-6 text-ui text-danger-foreground">
                  <FailureMessage failure={failure.failure} commands />
                  {step === "open" && (
                    <Link
                      to={settingsHref("github")}
                      onClick={onClose}
                      className="w-fit text-foreground underline underline-offset-2"
                    >
                      GitHub settings
                    </Link>
                  )}
                </div>
              )}
            </li>
          );
        })}
      </ol>
      <p role="status" className="sr-only">
        {current ? `${STEP_LABEL[current]}…` : ""}
      </p>
    </div>
  );
}

function StepIcon({ state }: { state: StepState }) {
  const className = "size-4 shrink-0 stroke-[1.5]";
  switch (state) {
    case "running":
      return (
        <LoaderCircle aria-hidden className={cn(className, "text-info motion-safe:animate-spin")} />
      );
    case "done":
      return <CheckIcon aria-hidden className={cn(className, "text-success")} />;
    case "skipped":
      return <CheckIcon aria-hidden className={cn(className, "text-muted-foreground")} />;
    case "failed":
      return <CircleAlertIcon aria-hidden className={cn(className, "text-danger")} />;
    default:
      return <CircleIcon aria-hidden className={cn(className, "text-muted-foreground")} />;
  }
}
