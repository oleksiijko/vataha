import type { FlowRun } from "@shared/contracts";
import { ArrowLeft, ArrowUpRight, FlaskConical, GitFork, ListPlus } from "lucide-react";
import { Link } from "react-router";
import { openQuotedTask } from "@/app/dialog-store";
import { useFlow, useFlowRun, useTask } from "@/lib/data";
import { Button } from "@/ui/button";
import { CopyButton } from "@/ui/copy-button";
import { IconButton } from "@/ui/icon-button";
import { WhatIfButton } from "../flows/RunFlowDialog";

type Baseline = NonNullable<FlowRun["state"]["whatIf"]>;
type Answer = Pick<Baseline, "decision" | "acceptanceTest">;

interface ComparisonProps {
  run: FlowRun;
  baseline: Baseline;
  answer: Answer;
}

export function DecisionComparison({ run, baseline, answer }: ComparisonProps) {
  const history = run.flowId ? `/flows/${run.flowId}?tab=runs` : "/flows";
  const flow = useFlow(run.flowId ?? undefined).data;
  const source = useFlowRun(baseline.sourceRunId);
  const original =
    source.isSuccess &&
    !source.isPlaceholderData &&
    source.data.run.id === baseline.sourceRunId &&
    source.data.run.state.projectId === run.state.projectId
      ? source.data.run
      : null;
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <header className="flex flex-wrap items-center gap-2 border-b border-border p-3 md:px-4">
        <IconButton label={run.flowId ? "Back to runs" : "Back to flows"} asChild>
          <Link to={history}>
            <ArrowLeft />
          </Link>
        </IconButton>
        <h1 className="mr-auto text-title-sm">Compare decisions</h1>
        {flow && original && <WhatIfButton flow={flow} run={original} />}
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto grid max-w-5xl gap-4 p-4 text-body [overflow-wrap:anywhere] md:p-6">
          <div className="grid gap-1">
            <h2 className="text-label text-muted-foreground">Original question</h2>
            <p className="max-h-36 overflow-auto whitespace-pre-wrap">{baseline.question}</p>
          </div>
          <div className="flex gap-3 rounded-lg bg-surface-2 p-4">
            <GitFork className="mt-0.5 size-4 shrink-0" aria-hidden />
            <div className="grid min-w-0 gap-1">
              <h2 className="text-label">Changed assumption</h2>
              <p className="max-h-36 overflow-auto whitespace-pre-wrap">{run.state.goal}</p>
            </div>
          </div>
          {source.error && (
            <div role="alert" className="flex flex-wrap items-center gap-2 text-ui">
              Couldn’t load the original run. Showing its saved decision.
              <Button variant="link" size="sm" onClick={() => void source.refetch()}>
                Try again
              </Button>
            </div>
          )}
          <div className="grid items-stretch gap-4 md:grid-cols-2">
            <DecisionColumn
              title="Original"
              answer={baseline}
              runId={baseline.sourceRunId}
              evidence={original}
              projectId={run.state.projectId}
            />
            <DecisionColumn
              title="What if"
              answer={answer}
              runId={run.id}
              evidence={run}
              projectId={run.state.projectId}
            />
          </div>
        </div>
      </div>
    </div>
  );
}

interface ColumnProps {
  title: string;
  answer: Answer;
  runId: string;
  projectId: string;
  evidence: FlowRun | null;
}

function DecisionColumn({ title, answer, runId, projectId, evidence }: ColumnProps) {
  const card = useTask(evidence?.taskId);
  const roomId =
    card.isSuccess &&
    card.data?.kind === "flow" &&
    card.data.projectId === projectId &&
    card.data.id === evidence?.taskId
      ? card.data.roomId
      : null;
  const assumption = evidence?.state.whatIf && evidence.state.goal;
  const text = [
    answer.decision,
    assumption && `Changed assumption\n${assumption}`,
    `Proposed acceptance test\n${answer.acceptanceTest}`,
  ]
    .filter(Boolean)
    .join("\n\n");
  return (
    <article
      aria-label={title}
      className="grid min-w-0 gap-4 rounded-lg border border-border p-4 md:row-span-4 md:grid-rows-subgrid md:p-5"
    >
      <header className="flex items-center justify-between gap-2">
        <h2 className="text-title-sm">{title}</h2>
        <CopyButton label={`Copy ${title} decision and test`} text={text} />
      </header>
      <p className="whitespace-pre-wrap">{answer.decision}</p>
      <div className="grid content-start gap-2 border-t border-border pt-4">
        <h3 className="flex items-center gap-2 font-medium text-ui">
          <FlaskConical aria-hidden className="size-4 text-muted-foreground" />
          Proposed acceptance test
        </h3>
        <p className="whitespace-pre-wrap text-ui text-muted-foreground">{answer.acceptanceTest}</p>
      </div>
      <footer className="mt-auto flex flex-wrap items-center justify-between gap-2 pt-2">
        <Button
          variant="outline"
          size="sm"
          onClick={() =>
            openQuotedTask({
              id: `new-task.decision.${runId}`,
              projectId,
              text,
              instruction:
                "Check this proposal against the current project. Reproduce the case first, then report whether the proposed change is needed.",
            })
          }
        >
          <ListPlus aria-hidden />
          Draft task
        </Button>
        {evidence && (
          <Link
            to={`/flow-runs/${runId}?view=run`}
            className="text-ui text-muted-foreground underline-offset-4 hover:underline"
          >
            View run
          </Link>
        )}
        {roomId && (
          <Link
            to={`/rooms/${roomId}`}
            className="inline-flex items-center gap-1 text-ui text-muted-foreground underline-offset-4 hover:underline"
          >
            Room <ArrowUpRight className="size-3.5" aria-hidden />
          </Link>
        )}
      </footer>
    </article>
  );
}
