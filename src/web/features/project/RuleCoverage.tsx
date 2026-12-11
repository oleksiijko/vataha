import { rulesCannotStop } from "@shared/config-display";
import { useProjectConfig, useStateQuery } from "@/lib/data";
import { describeFailure } from "@/lib/failure";
import { Button } from "@/ui/button";
import { FailureMessage } from "@/ui/failure";

/** The same limitation the core explains before a task starts with a deny rule. */
export function RuleCoverage({ projectId }: { projectId: string }) {
  const config = useProjectConfig(projectId);
  const state = useStateQuery().data;
  if (config.error)
    return (
      <div role="alert" className="grid gap-2 text-ui">
        <FailureMessage failure={describeFailure(config.error)} />
        <Button variant="outline" onClick={() => void config.refetch()}>
          Read rules again
        </Button>
      </div>
    );
  if (!config.data?.effective.rules.some((rule) => rule.decision === "deny") || !state) return null;
  const agentIds = new Set(
    state.tasks
      .filter((task) => task.projectId === projectId && task.archivedAt === null)
      .map((task) => task.agentId),
  );
  const engineIds = new Set(
    state.agents.filter((agent) => agentIds.has(agent.id)).map((agent) => agent.engineId),
  );
  return (
    <div className="grid gap-2">
      {state.engines
        .filter((engine) => engineIds.has(engine.id) && !engine.followsRules)
        .map((engine) => (
          <p key={engine.id} className="text-ui text-muted-foreground">
            {rulesCannotStop(engine.label)}
          </p>
        ))}
    </div>
  );
}
