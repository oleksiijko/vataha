import { FLOW_TEMPLATES } from "@shared/flow-templates";
import { FLOW_DEFAULT_MAX_STEPS } from "@shared/limits";
import { useQuery } from "@tanstack/react-query";
import { ArrowLeft, Plus } from "lucide-react";
import { useState } from "react";
import { Link, useNavigate } from "react-router";
import { api } from "@/lib/api";
import { useCurrentProject } from "@/lib/current-project";
import { applyLocally, useFlows } from "@/lib/data";
import { describeFailure } from "@/lib/failure";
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
import { ListSkeleton } from "@/ui/states";
import { AgentPicker } from "./parts";
import { nextFlowName, type TemplateId, templateGraph, templateRoles } from "./templates";

export function NewFlowDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {open && <NewFlowForm onClose={() => onOpenChange(false)} />}
    </Dialog>
  );
}
function NewFlowForm({ onClose }: { onClose: () => void }) {
  const navigate = useNavigate();
  const flows = useFlows().data ?? [];
  const project = useCurrentProject();
  const agents = useQuery({
    queryKey: ["agents", "flow-picker"],
    queryFn: ({ signal }) => api.agents.list(signal),
    staleTime: 0,
  });
  const [template, setTemplate] = useState<TemplateId | null>(null);
  const [roles, setRoles] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<unknown>(null);
  const chosen = FLOW_TEMPLATES.find((entry) => entry.id === template);
  async function create(id: TemplateId | null) {
    if (busy) return;
    setBusy(true);
    setFailure(null);
    try {
      const graph = id
        ? templateGraph(id, roles, project?.checkCommand ?? "bun test")
        : { blocks: [], edges: [], startBlockId: "", maxSteps: FLOW_DEFAULT_MAX_STEPS };
      const name = nextFlowName(
        FLOW_TEMPLATES.find((entry) => entry.id === id)?.name ?? "Untitled flow",
        flows.map((flow) => flow.name),
      );
      const flow = await api.flows.create({ name, graph });
      applyLocally({ t: "flow.updated", flow });
      onClose();
      navigate(`/flows/${flow.id}`);
    } catch (error) {
      setFailure(error);
    } finally {
      setBusy(false);
    }
  }
  return (
    <DialogContent
      showCloseButton={!busy}
      className="max-h-[90svh] overflow-y-auto sm:max-w-[560px]"
      onInteractOutside={(event) => {
        if (busy) event.preventDefault();
      }}
      onEscapeKeyDown={(event) => {
        if (busy) event.preventDefault();
      }}
    >
      <DialogHeader>
        <DialogTitle>{chosen ? chosen.name : "New flow"}</DialogTitle>
        <DialogDescription className="sr-only">
          {chosen
            ? "Choose the agent for each role."
            : "Start with a blank canvas or a ready flow."}
        </DialogDescription>
      </DialogHeader>
      {!template ? (
        <div className="grid gap-2 sm:grid-cols-2">
          <button
            type="button"
            disabled={busy}
            className="flex min-h-28 flex-col items-start justify-between gap-3 rounded-lg border border-border p-4 text-left hover:bg-surface-2"
            onClick={() => void create(null)}
          >
            <Plus className="size-5 text-muted-foreground" />{" "}
            <span className="font-medium">Blank</span>
          </button>
          {FLOW_TEMPLATES.map((entry) => (
            <button
              type="button"
              key={entry.id}
              disabled={busy}
              className="flex min-h-28 flex-col items-start justify-between gap-3 rounded-lg border border-border p-4 text-left hover:bg-surface-2"
              onClick={() => setTemplate(entry.id)}
            >
              <TemplateDiagram id={entry.id} />
              <span className="font-medium">{entry.name}</span>
            </button>
          ))}
        </div>
      ) : (
        <div className="grid gap-4">
          {agents.isLoading ? (
            <ListSkeleton rows={3} />
          ) : agents.error ? (
            <div role="alert">
              <FailureMessage failure={describeFailure(agents.error)} />
              <Button variant="outline" onClick={() => void agents.refetch()}>
                Try again
              </Button>
            </div>
          ) : agents.data?.length === 0 ? (
            <Button asChild variant="outline">
              <Link to="/agents?new=1">Create an agent first</Link>
            </Button>
          ) : (
            templateRoles(template).map((role) => (
              <AgentPicker
                key={role}
                id={`role-${role}`}
                label={role.replace(/(\d)$/, " $1").replace(/^./, (letter) => letter.toUpperCase())}
                value={roles[role] ?? ""}
                agents={agents.data ?? []}
                onChange={(id) => setRoles((current) => ({ ...current, [role]: id }))}
              />
            ))
          )}
        </div>
      )}
      {failure !== null && (
        <div role="alert" className="text-danger-foreground">
          <FailureMessage failure={describeFailure(failure)} />
        </div>
      )}
      {template && (
        <DialogFooter>
          <Button variant="outline" disabled={busy} onClick={() => setTemplate(null)}>
            <ArrowLeft /> Back
          </Button>
          <Button
            disabled={
              busy ||
              templateRoles(template).some(
                (role) => !roles[role] || !agents.data?.some((agent) => agent.id === roles[role]),
              )
            }
            onClick={() => void create(template)}
          >
            {busy ? "Creating…" : "Create flow"}
          </Button>
        </DialogFooter>
      )}
    </DialogContent>
  );
}
function TemplateDiagram({ id }: { id: TemplateId }) {
  const race = id === "race-two-models";
  const parallel = id === "research-in-parallel";
  return (
    <svg width="160" height="38" viewBox="0 0 160 38" aria-hidden className="text-muted-foreground">
      {race || parallel ? (
        <>
          <path d="M28 10H70L100 19H130M28 28H70L100 19" fill="none" stroke="currentColor" />
          <rect
            x="4"
            y="3"
            width="26"
            height="14"
            rx="3"
            fill="var(--surface-2)"
            stroke="currentColor"
          />
          <rect
            x="4"
            y="22"
            width="26"
            height="14"
            rx="3"
            fill="var(--surface-2)"
            stroke="currentColor"
          />
          <rect
            x="128"
            y="12"
            width="26"
            height="14"
            rx="3"
            fill="var(--surface-2)"
            stroke="currentColor"
          />
        </>
      ) : (
        <>
          <path d="M30 19H130" stroke="currentColor" />
          {[4, 64, 124].map((x) => (
            <rect
              key={x}
              x={x}
              y="9"
              width="30"
              height="20"
              rx="4"
              fill="var(--surface-2)"
              stroke="currentColor"
            />
          ))}
          {id === "build-check-approve" && (
            <path d="M79 30V36H19V30" fill="none" stroke="currentColor" />
          )}
        </>
      )}
    </svg>
  );
}
