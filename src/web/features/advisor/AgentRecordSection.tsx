import { useAgentRecords } from "@/lib/data";
import { describeFailure } from "@/lib/failure";
import { Button } from "@/ui/button";
import { Hint } from "@/ui/help";
import { ErrorState, ListSkeleton } from "@/ui/states";
import { AdvisorFigure } from "./AdvisorPage";
import { METRICS } from "./advisor-model";
import { TipRow } from "./TipRow";

export function AgentRecordSection({ agentId, name }: { agentId: string; name: string }) {
  const query = useAgentRecords();
  const record = query.data?.find((entry) => entry.agentId === agentId);
  return (
    <section
      aria-labelledby="agent-record-title"
      className="grid gap-4 border-t border-border pt-4"
    >
      <div className="flex items-center gap-2">
        <h2 id="agent-record-title" className="text-title-sm">
          Record
        </h2>
        <Hint label="About this record">
          The last 30 days across every project. Tasks and their history are attributed to their
          current agent.
        </Hint>
      </div>
      {query.isPending ? (
        <ListSkeleton rows={4} withLeading={false} />
      ) : query.error ? (
        <ErrorState
          title="Could not load the record"
          description={describeFailure(query.error).message}
          className="py-3"
          action={
            <Button type="button" variant="outline" onClick={() => void query.refetch()}>
              Try again
            </Button>
          }
        />
      ) : record ? (
        <>
          <dl className="grid grid-cols-2 gap-4">
            <AdvisorFigure
              label="Finished tasks"
              definition="Tasks Done now whose last move to Done falls in the last 30 days."
              figure={{ value: record.finishedTasks, reason: null, sample: record.finishedTasks }}
              kind="number"
            />
            <AdvisorFigure
              label="Checks passed first time"
              definition={METRICS[2].definition}
              figure={record.checksPassedFirstTime}
              kind="share"
            />
            <AdvisorFigure
              label="Median turn time"
              definition="Completed turns that ended in the last 30 days. Turns ending before they started are left out."
              figure={record.medianTurnMs}
              kind="duration"
            />
            <AdvisorFigure
              label="Tokens per finished task"
              definition={METRICS[3].definition}
              figure={record.tokensPerFinishedTask}
              kind="number"
            />
          </dl>
          {record.tip && (
            <>
              <p className="font-medium text-ui">Ready to work freely</p>
              <TipRow tip={record.tip} subject={name} />
            </>
          )}
        </>
      ) : (
        <p className="text-ui text-muted-foreground">No record yet.</p>
      )}
    </section>
  );
}
