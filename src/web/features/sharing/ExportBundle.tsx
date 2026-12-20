import { blockAgentIds } from "@shared/flow-graph";
import { useQuery } from "@tanstack/react-query";
import { Download } from "lucide-react";
import { useState } from "react";
import { api } from "@/lib/api";
import { useAgents, useFlows, useStateQuery } from "@/lib/data";
import { describeFailure } from "@/lib/failure";
import { Button } from "@/ui/button";
import { Checkbox } from "@/ui/checkbox";
import { CopyButton } from "@/ui/copy-button";
import {
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/ui/dialog";
import { FailureMessage } from "@/ui/failure";
import { Hint } from "@/ui/help";
import { Truncated } from "@/ui/layout";

export function ExportBundle({ onClose }: { onClose: () => void }) {
  const state = useStateQuery();
  const agents = useAgents().data ?? [];
  const flows = useFlows().data ?? [];
  const [agentIds, setAgentIds] = useState<string[]>([]);
  const [flowIds, setFlowIds] = useState<string[]>([]);
  const dependencies = new Set(flowIds);
  for (const id of dependencies) {
    for (const block of flows.find((flow) => flow.id === id)?.graph.blocks ?? []) {
      if (block.type === "subflow") dependencies.add(block.flowId);
    }
  }
  const required = new Set(
    flows
      .filter((flow) => dependencies.has(flow.id))
      .flatMap((flow) => flow.graph.blocks.flatMap(blockAgentIds)),
  );
  const query = useQuery({
    queryKey: [
      "bundle-export",
      agentIds,
      flowIds,
      agents.map((agent) => [agent.id, agent.revision]),
      flows.map((flow) => [flow.id, flow.revision]),
    ],
    queryFn: ({ signal }) => api.sharing.export({ agentIds, flowIds }, signal),
    enabled: agentIds.length + flowIds.length > 0,
    staleTime: 0,
  });
  const text = query.data ? JSON.stringify(query.data) : "";
  const ready = !!text && !query.isFetching && !query.isError;
  const [saveError, setSaveError] = useState<unknown>(null);
  const download = () => {
    if (!ready) return;
    try {
      const url = URL.createObjectURL(new Blob([text], { type: "application/json" }));
      const link = document.createElement("a");
      link.href = url;
      link.download = "vataha-crew.json";
      link.click();
      // Give browsers time to start the download before releasing its blob.
      setTimeout(() => URL.revokeObjectURL(url), 30_000);
      setSaveError(null);
    } catch (error) {
      setSaveError(error);
    }
  };
  return (
    <DialogContent className="max-h-[90dvh] max-w-xl overflow-y-auto" data-testid="export-bundle">
      <DialogHeader>
        <DialogTitle>Export crew</DialogTitle>
        <DialogDescription className="sr-only">
          Choose agents and flows to share as a file.
        </DialogDescription>
      </DialogHeader>
      <div className="flex items-center justify-between gap-2 text-ui">
        <span>
          Agents and flows{" "}
          <Hint label="What is exported">
            Flow dependencies are included. Subflows become standalone steps. Instructions, skills
            and extra arguments are exported. Credentials, environment values, tasks and history
            stay on this computer.
          </Hint>
        </span>
        <Button
          variant="ghost"
          size="sm"
          onClick={() => {
            setAgentIds(agents.map((agent) => agent.id));
            setFlowIds(flows.map((flow) => flow.id));
          }}
        >
          Select all
        </Button>
      </div>
      {state.isPending ? (
        <p role="status">Loading crew…</p>
      ) : state.isError ? (
        <div role="alert">
          <FailureMessage failure={describeFailure(state.error)} />
          <Button variant="link" onClick={() => void state.refetch()}>
            Try again
          </Button>
        </div>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2">
          <fieldset className="min-w-0">
            <legend className="mb-2 font-medium text-ui">Agents</legend>
            <ul className="max-h-56 space-y-1 overflow-y-auto">
              {agents.map((agent) => (
                <li key={agent.id}>
                  <label
                    htmlFor={`export-agent-${agent.id}`}
                    className="flex cursor-pointer items-center gap-2 rounded-md p-1.5 hover:bg-accent"
                  >
                    <Checkbox
                      id={`export-agent-${agent.id}`}
                      checked={agentIds.includes(agent.id) || required.has(agent.id)}
                      disabled={required.has(agent.id)}
                      onCheckedChange={(checked) =>
                        setAgentIds((ids) =>
                          checked ? [...ids, agent.id] : ids.filter((id) => id !== agent.id),
                        )
                      }
                    />
                    <Truncated className="text-ui">{agent.name}</Truncated>
                    {required.has(agent.id) && (
                      <span className="ml-auto text-meta text-muted-foreground">Required</span>
                    )}
                  </label>
                </li>
              ))}
            </ul>
            {!agents.length && <p className="text-ui text-muted-foreground">No agents yet.</p>}
          </fieldset>
          <fieldset className="min-w-0">
            <legend className="mb-2 font-medium text-ui">Flows</legend>
            <ul className="max-h-56 space-y-1 overflow-y-auto">
              {flows.map((flow) => (
                <li key={flow.id}>
                  <label
                    htmlFor={`export-flow-${flow.id}`}
                    className="flex cursor-pointer items-center gap-2 rounded-md p-1.5 hover:bg-accent"
                  >
                    <Checkbox
                      id={`export-flow-${flow.id}`}
                      checked={flowIds.includes(flow.id)}
                      onCheckedChange={(checked) =>
                        setFlowIds((ids) =>
                          checked ? [...ids, flow.id] : ids.filter((id) => id !== flow.id),
                        )
                      }
                    />
                    <Truncated className="text-ui">{flow.name}</Truncated>
                  </label>
                </li>
              ))}
            </ul>
            {!flows.length && <p className="text-ui text-muted-foreground">No flows yet.</p>}
          </fieldset>
        </div>
      )}
      {query.isFetching && (
        <p role="status" className="text-ui text-muted-foreground">
          Preparing export…
        </p>
      )}
      {query.isError && (
        <div role="alert">
          <FailureMessage failure={describeFailure(query.error)} />
        </div>
      )}
      {ready && (
        <p role="status" className="text-ui text-muted-foreground">
          {query.data?.agents.length} agents · {query.data?.flows.length} flows ·{" "}
          {Math.ceil(new TextEncoder().encode(text).byteLength / 1024)} KB
        </p>
      )}
      {saveError !== null && (
        <div role="alert">
          <FailureMessage failure={describeFailure(saveError)} />
        </div>
      )}
      <DialogFooter>
        <Button variant="ghost" size="lg" onClick={onClose}>
          Close
        </Button>
        <CopyButton
          text={text}
          label="Copy bundle"
          size="icon-lg"
          disabledReason={ready ? undefined : "Select a ready export first"}
        />
        <Button size="lg" disabled={!ready} onClick={download}>
          <Download />
          Download file
        </Button>
      </DialogFooter>
    </DialogContent>
  );
}
