import type { Figure } from "@shared/contracts";
import { useEffect, useRef, useState } from "react";
import { useSearchParams } from "react-router";
import { openAddProject } from "@/app/dialog-store";
import { RuleCoverage } from "@/features/project/RuleCoverage";
import { useCurrentProject } from "@/lib/current-project";
import { useAdvisor, useStateQuery } from "@/lib/data";
import { describeFailure } from "@/lib/failure";
import { useKeepFocus } from "@/lib/keep-focus";
import { Button } from "@/ui/button";
import { Hint } from "@/ui/help";
import { PageHeader, Truncated } from "@/ui/layout";
import { Segmented } from "@/ui/segmented";
import { Skeleton } from "@/ui/skeleton";
import { EmptyState, ErrorState, ListSkeleton } from "@/ui/states";
import { formatFigure, METRICS, tipSubject } from "./advisor-model";
import { TipRow } from "./TipRow";

export function AdvisorPage() {
  const state = useStateQuery();
  const project = useCurrentProject();
  const [period, setPeriod] = useState<"7" | "30">("7");
  const query = useAdvisor(project?.id, period === "7" ? 7 : 30);
  const page = useRef<HTMLDivElement>(null);
  const [params] = useSearchParams();
  const tipId = params.get("tip");
  const focusedTip = useRef<string | null>(null);
  useEffect(() => {
    if (!tipId || focusedTip.current === tipId || !query.data) return;
    const tip = document.getElementById(`advisor-tip-${tipId}`);
    if (tip) {
      tip.focus();
      tip.scrollIntoView({ block: "center" });
      focusedTip.current = tipId;
    }
  }, [tipId, query.data]);
  useKeepFocus(page);
  const error = state.error ?? query.error;
  return (
    <div ref={page} className="flex min-h-0 flex-1 flex-col">
      <PageHeader title="Advisor" className="px-4 sm:px-6" />
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto grid w-full max-w-[768px] gap-6 p-4 sm:p-6">
          {state.isPending ? (
            <ListSkeleton rows={4} />
          ) : error ? (
            <ErrorState
              title="Could not load the Advisor"
              description={describeFailure(error).message}
              details={describeFailure(error).details ?? undefined}
              action={
                <Button
                  variant="outline"
                  onClick={() => {
                    void state.refetch();
                    void query.refetch();
                  }}
                >
                  Try again
                </Button>
              }
            />
          ) : !project ? (
            <EmptyState
              headline="Add a project first"
              actions={[
                <Button key="add" onClick={openAddProject}>
                  Add project
                </Button>,
              ]}
            />
          ) : (
            <>
              <div className="flex flex-wrap items-center justify-between gap-3">
                <Truncated className="min-w-0 text-ui text-muted-foreground">
                  {project.name}
                </Truncated>
                <Segmented
                  label="Period"
                  options={[
                    { value: "7", label: "7 days" },
                    { value: "30", label: "30 days" },
                  ]}
                  value={period}
                  onValueChange={setPeriod}
                />
              </div>
              <section aria-label="Numbers">
                <dl className="grid grid-cols-2 gap-x-4 gap-y-6 sm:grid-cols-4">
                  {METRICS.map((metric) =>
                    query.data ? (
                      <AdvisorFigure
                        key={metric.key}
                        label={metric.label}
                        definition={metric.definition}
                        kind={metric.kind}
                        figure={query.data.metrics[metric.key]}
                      />
                    ) : (
                      <div
                        key={metric.key}
                        className="grid gap-3"
                        role="status"
                        aria-label={`Loading ${metric.label}`}
                      >
                        <Skeleton className="h-4 w-full" />
                        <Skeleton className="h-8 w-16" />
                      </div>
                    ),
                  )}
                </dl>
              </section>
              <section aria-labelledby="advisor-tips">
                <h2 id="advisor-tips" className="border-b border-border pb-3 text-title-sm">
                  Tips
                </h2>
                {!query.data ? (
                  <ListSkeleton rows={5} />
                ) : (
                  <>
                    {!query.data.enoughData && (
                      <p className="py-4 text-ui text-muted-foreground">
                        Not enough finished work yet
                      </p>
                    )}
                    {query.data.enoughData && query.data.tips.length === 0 && (
                      <EmptyState headline="Nothing to fix" className="py-10" />
                    )}
                    <ul>
                      {query.data.tips.map((tip) => (
                        <li
                          key={tip.id}
                          id={`advisor-tip-${tip.id}`}
                          tabIndex={-1}
                          data-focus-row={tip.id}
                          className="rounded-sm"
                        >
                          <TipRow
                            tip={tip}
                            subject={state.data ? tipSubject(tip, state.data) : project.name}
                          />
                        </li>
                      ))}
                    </ul>
                  </>
                )}
              </section>
              <RuleCoverage projectId={project.id} />
            </>
          )}
        </div>
      </div>
    </div>
  );
}

export function AdvisorFigure({
  label,
  definition,
  figure,
  kind,
}: {
  label: string;
  definition: string;
  figure: Figure;
  kind: "duration" | "number" | "share";
}) {
  return (
    <div className="min-w-0">
      <dt className="mb-2 flex items-start gap-1.5 text-meta text-muted-foreground">
        {label}
        <Hint label={`How ${label.toLowerCase()} is counted`}>
          {definition} {figure.reason}
        </Hint>
      </dt>
      <dd className="text-display tabular-nums">{formatFigure(figure, kind)}</dd>
    </div>
  );
}
