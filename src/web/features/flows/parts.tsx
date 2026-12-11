import type { Agent, Attention, FlowRun } from "@shared/contracts";
import { Link, matchRoutes } from "react-router";
import { routes } from "@/app/routes";
import { Badge } from "@/ui/badge";
import { Field } from "@/ui/field";
import { fieldClass } from "@/ui/input";
import { statusLabel } from "@/ui/status";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/ui/tooltip";

export function AgentPicker({
  id,
  label,
  value,
  agents,
  onChange,
}: {
  id: string;
  label: string;
  value: string;
  agents: readonly Agent[];
  onChange: (id: string) => void;
}) {
  return (
    <Field id={id} label={label}>
      <select
        id={id}
        value={value}
        className={`${fieldClass} h-8 px-2`}
        onChange={(event) => onChange(event.target.value)}
      >
        <option value="">Choose an agent</option>
        {value && !agents.some((agent) => agent.id === value) && (
          <option value={value}>Agent no longer available</option>
        )}
        {agents.map((agent) => (
          <option key={agent.id} value={agent.id}>
            {agent.name}
          </option>
        ))}
      </select>
    </Field>
  );
}

export function RunStatus({ run, attention }: { run: FlowRun; attention?: Attention }) {
  if (run.status === "running" && attention)
    return <Badge variant="warning">{statusLabel("needs_you", attention)}</Badge>;
  switch (run.status) {
    case "running":
      return <Badge variant="info">Working</Badge>;
    case "completed":
      return <Badge variant="success">Done</Badge>;
    case "stopped":
      return <Badge variant="outline">Stopped</Badge>;
    case "blocked":
      if (run.state.blocked?.kind === "debate")
        return <Badge variant="warning">Review objections</Badge>;
      if (run.state.blocked?.kind === "max_steps")
        return <Badge variant="warning">Step limit reached</Badge>;
      return <Badge variant="danger">Failed</Badge>;
    case "waiting": {
      const labels = {
        gate: "Waiting for approval",
        pick: "Pick a winner",
        branch: "Choose the way on",
      };
      return <Badge variant="warning">{labels[run.state.waiting?.kind ?? "gate"]}</Badge>;
    }
  }
}

export function CanvasFloorSwitch({
  flowId,
  runId,
  view = "canvas",
}: {
  flowId: string | null;
  runId?: string;
  view?: "canvas" | "floor";
}) {
  const floorExists =
    matchRoutes(routes, "/floor")?.some((match) => match.route.path === "floor") ?? false;
  const available = floorExists && (runId !== undefined || flowId !== null);
  const floorPath = runId ? `/floor?run=${runId}` : `/floor?flow=${flowId}`;
  const canvasPath = runId ? `/flow-runs/${runId}` : `/flows/${flowId}`;
  return (
    <fieldset
      className="flex shrink-0 items-center rounded-lg border border-border bg-surface-2 p-0.5 text-meta"
      aria-label="Flow view"
    >
      {view === "canvas" ? (
        <span className="rounded-md bg-raised px-2 py-1 font-medium">Canvas</span>
      ) : (
        <Link
          to={canvasPath}
          className="rounded-md px-2 py-1 text-muted-foreground hover:text-foreground"
        >
          Canvas
        </Link>
      )}
      {view === "floor" ? (
        <span className="rounded-md bg-raised px-2 py-1 font-medium">Floor</span>
      ) : available ? (
        <Link
          to={floorPath}
          className="rounded-md px-2 py-1 text-muted-foreground hover:text-foreground"
        >
          Floor
        </Link>
      ) : (
        <Tooltip>
          <TooltipTrigger asChild>
            <button
              type="button"
              aria-disabled="true"
              className="rounded-md px-2 py-1 text-muted-foreground opacity-60"
            >
              Floor
            </button>
          </TooltipTrigger>
          <TooltipContent>
            {floorExists ? "The flow was deleted" : "Floor is not built yet"}
          </TooltipContent>
        </Tooltip>
      )}
    </fieldset>
  );
}
