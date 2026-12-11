import type { ConfigDecision, ConfigReview } from "@shared/config";
import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Link } from "react-router";
import { toast } from "sonner";
import { api } from "@/lib/api";
import { readAgain, STATE_KEY } from "@/lib/data";
import { describeFailure, type Failure } from "@/lib/failure";
import { type GuardedAction, useGuardedAction } from "@/lib/guarded-action";
import { Button } from "@/ui/button";
import { FailureMessage } from "@/ui/failure";
import { InlineCode } from "@/ui/inline-code";

/** Shared by the project file and the Inbox: approve exactly the version shown. */
export function ConfigReviewCard({
  review,
  actionGuard,
}: {
  review: ConfigReview;
  actionGuard?: GuardedAction;
}) {
  const client = useQueryClient();
  const localGuard = useGuardedAction();
  const guard = actionGuard ?? localGuard;
  const [failure, setFailure] = useState<Failure | null>(null);
  const decide = (decision: ConfigDecision["decision"]) =>
    guard.run(
      async () => {
        setFailure(null);
        try {
          await api.config.decide(review.projectId, {
            hash: review.hash,
            expectedRevision: review.baselineRevision,
            decision,
          });
          toast.success(
            decision === "approve" ? "Configuration approved" : "Configuration rejected",
          );
        } finally {
          await Promise.all([
            readAgain(client, { queryKey: ["config-reviews"] }),
            readAgain(client, { queryKey: ["project-config", review.projectId] }),
            readAgain(client, { queryKey: ["project-rules", review.projectId] }),
            readAgain(client, { queryKey: ["advisor"] }),
            readAgain(client, { queryKey: STATE_KEY }),
          ]);
        }
      },
      (error) => setFailure(describeFailure(error)),
    );
  return (
    <article
      data-testid="config-review"
      className="grid gap-3 rounded-md border border-border border-l-2 border-l-warning p-3 text-ui"
    >
      <div className="grid gap-1">
        <Link
          to={`/projects/${review.projectId}?view=settings`}
          className="w-fit rounded-sm font-medium hover:underline"
        >
          {review.projectName}
        </Link>
        <p>
          {review.deleted
            ? "The approved project file was deleted"
            : "Project file changes to review"}
        </p>
      </div>
      {review.summary && (
        <p className="[overflow-wrap:anywhere]">
          <InlineCode text={review.summary} />
        </p>
      )}
      {review.problem ? (
        <p
          role="alert"
          className="whitespace-pre-wrap text-danger-foreground [overflow-wrap:anywhere]"
        >
          {review.problem}
        </p>
      ) : review.changes.length === 0 ? (
        <p className="text-muted-foreground">No settings change.</p>
      ) : (
        <dl className="divide-y divide-border">
          {review.changes.map((change, index) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: the core returns positional review rows, including repeated Rule labels
            <div key={index} className="grid gap-1 py-2">
              <dt className="font-medium">{change.field}</dt>
              <dd className="grid gap-1 sm:grid-cols-2 sm:gap-4">
                <div className="min-w-0">
                  <span className="text-meta text-muted-foreground">Now</span>
                  <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">
                    <InlineCode text={change.was ?? "None"} />
                  </p>
                </div>
                <div className="min-w-0">
                  <span className="text-meta text-muted-foreground">After approving</span>
                  <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">
                    <InlineCode text={change.willBe ?? "None"} />
                  </p>
                </div>
              </dd>
            </div>
          ))}
        </dl>
      )}
      {failure && (
        <div role="alert" className="text-danger-foreground">
          <FailureMessage failure={failure} />
        </div>
      )}
      <div className="flex flex-wrap gap-2">
        {!review.problem && (
          <Button
            size="sm"
            variant="outline"
            disabled={guard.busy}
            onClick={() => void decide("approve")}
          >
            {review.deleted ? "Confirm deletion" : "Approve"}
          </Button>
        )}
        <Button
          size="sm"
          variant="ghost"
          disabled={guard.busy}
          onClick={() => void decide("dismiss")}
        >
          {review.deleted ? "Keep the approved version" : "Reject"}
        </Button>
      </div>
    </article>
  );
}
