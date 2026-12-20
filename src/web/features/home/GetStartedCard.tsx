import type { State } from "@shared/contracts";
import { useQueryClient } from "@tanstack/react-query";
import { CheckIcon, CircleIcon, XIcon } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router";
import { openAddProject, openNewTask } from "@/app/dialog-store";
import { api } from "@/lib/api";
import { SETTINGS_KEY, useSettings } from "@/lib/data";
import { describeFailure, type Failure } from "@/lib/failure";
import { useGuardedAction } from "@/lib/guarded-action";
import { Button } from "@/ui/button";
import { FailureMessage } from "@/ui/failure";
import { IconButton } from "@/ui/icon-button";
import { Skeleton } from "@/ui/skeleton";
import { GET_STARTED_SETTING, getStartedProgress } from "./home";

export function GetStartedCard({ state }: { state: State }) {
  const query = useSettings();
  const client = useQueryClient();
  const guard = useGuardedAction();
  const [error, setError] = useState<Failure | null>(null);
  const steps = getStartedProgress(state);
  const completed = steps.filter((step) => step.done).length;
  if (completed === steps.length || query.data?.[GET_STARTED_SETTING] === true) return null;
  if (query.isPending)
    return <Skeleton className="h-28 rounded-lg" aria-label="Loading Get started" />;
  if (query.error)
    return (
      <div role="alert" className="text-ui">
        <FailureMessage failure={describeFailure(query.error)} />
        <Button variant="link" onClick={() => void query.refetch()}>
          Try again
        </Button>
      </div>
    );

  return (
    <section
      className="rounded-lg border border-border p-3"
      aria-label="Get started"
      data-focus-row="get-started"
    >
      <div className="flex items-center justify-between gap-2">
        <h2 className="font-medium text-ui">
          Get started <span className="font-normal text-muted-foreground">· {completed} of 3</span>
        </h2>
        <IconButton
          label="Dismiss Get started"
          size="icon-sm"
          disabledReason={guard.busy ? "Saving…" : undefined}
          onClick={() =>
            void guard.run(
              async () => {
                setError(null);
                const settings = await api.settings.set(GET_STARTED_SETTING, {
                  value: true,
                  expectedRevision: query.data?.revision ?? 0,
                });
                client.setQueryData(SETTINGS_KEY, settings);
              },
              (failure) => {
                setError(describeFailure(failure));
                void query.refetch();
              },
            )
          }
        >
          <XIcon />
        </IconButton>
      </div>
      <ul className="mt-1 grid gap-1 sm:grid-cols-3 sm:gap-3">
        {steps.map((step) => (
          <li key={step.id} className="flex min-h-7 items-center gap-2 text-ui">
            {step.done ? (
              <CheckIcon aria-hidden className="size-3.5 shrink-0 text-success" />
            ) : (
              <CircleIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
            )}
            {step.done ? (
              <span className="text-muted-foreground">
                <span className="sr-only">Completed: </span>
                {step.label}
              </span>
            ) : step.id === "engine" ? (
              <Link
                to="/settings?section=engines"
                className="rounded-sm underline-offset-4 hover:underline"
              >
                {step.label}
              </Link>
            ) : (
              <Button
                variant="link"
                className="text-left font-normal"
                onClick={() => (step.id === "project" ? openAddProject() : openNewTask())}
              >
                {step.label}
              </Button>
            )}
          </li>
        ))}
      </ul>
      {error && (
        <div role="alert" className="mt-2 text-ui text-danger-foreground">
          <FailureMessage failure={error} />
        </div>
      )}
    </section>
  );
}
