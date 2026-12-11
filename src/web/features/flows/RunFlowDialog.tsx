import type { Flow } from "@shared/contracts";
import { runFlowSchema } from "@shared/contracts";
import { useState } from "react";
import { Link, useNavigate } from "react-router";
import { api } from "@/lib/api";
import { useCurrentProject } from "@/lib/current-project";
import { applyLocally, useProjects } from "@/lib/data";
import { describeFailure } from "@/lib/failure";
import { type GuardedAction, useGuardedAction } from "@/lib/guarded-action";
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
import { Field } from "@/ui/field";
import { fieldClass } from "@/ui/input";
import { Textarea } from "@/ui/textarea";

export function RunFlowDialog({
  flow,
  open,
  onOpenChange,
}: {
  flow: Flow;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const guard = useGuardedAction();
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!guard.isRunning()) onOpenChange(next);
      }}
    >
      {open && <RunForm flow={flow} actionGuard={guard} onClose={() => onOpenChange(false)} />}
    </Dialog>
  );
}
function RunForm({
  flow,
  onClose,
  actionGuard: guard,
}: {
  flow: Flow;
  onClose: () => void;
  actionGuard: GuardedAction;
}) {
  const projects = useProjects().data ?? [];
  const current = useCurrentProject();
  const navigate = useNavigate();
  const [goal, setGoal] = useState("");
  const [projectId, setProjectId] = useState(current?.id ?? "");
  const { busy } = guard;
  const [failure, setFailure] = useState<unknown>(null);
  const races = flow.graph.blocks.filter((block) => block.type === "race");
  const contenders = Math.max(0, ...races.map((block) => block.contenders.length));
  const valid = runFlowSchema.safeParse({ goal, projectId });
  function run() {
    if (!valid.success) return;
    return guard.run(async () => {
      setFailure(null);
      const run = await api.flows.run(flow.id, valid.data);
      applyLocally({ t: "flow_run.updated", run });
      onClose();
      navigate(`/flow-runs/${run.id}`);
    }, setFailure);
  }
  return (
    <DialogContent
      className="grid-cols-1"
      showCloseButton={!busy}
      onInteractOutside={(event) => {
        if (guard.isRunning()) event.preventDefault();
      }}
      onEscapeKeyDown={(event) => {
        if (guard.isRunning()) event.preventDefault();
      }}
    >
      <DialogHeader>
        <DialogTitle className="break-words">Run {flow.name}</DialogTitle>
        <DialogDescription className={contenders ? "" : "sr-only"}>
          {contenders
            ? `Runs up to ${contenders} agents on the same job`
            : "Choose the goal and project."}
        </DialogDescription>
      </DialogHeader>
      <form
        className="grid min-w-0 gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          void run();
        }}
      >
        <Field id="flow-goal" label="Goal">
          <Textarea
            id="flow-goal"
            value={goal}
            rows={4}
            disabled={busy}
            onChange={(event) => setGoal(event.target.value)}
            placeholder="What should the crew do?"
          />
        </Field>
        <Field id="flow-project" label="Project">
          <select
            id="flow-project"
            className={`${fieldClass} h-9 min-w-0 px-2`}
            value={projectId}
            disabled={busy}
            onChange={(event) => setProjectId(event.target.value)}
          >
            <option value="">Choose a project</option>
            {projects.map((project) => (
              <option key={project.id} value={project.id}>
                {project.name}
              </option>
            ))}
          </select>
        </Field>
        {projects.length === 0 && (
          <Button asChild variant="outline">
            <Link to="/settings?section=projects">Add a project first</Link>
          </Button>
        )}
        {failure !== null && (
          <div role="alert" className="text-danger-foreground">
            <FailureMessage failure={describeFailure(failure)} />
          </div>
        )}
        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            disabled={busy}
            onClick={() => {
              if (!guard.isRunning()) onClose();
            }}
          >
            Cancel
          </Button>
          <Button type="submit" disabled={busy || !valid.success}>
            {busy ? "Starting…" : "Run"}
          </Button>
        </DialogFooter>
      </form>
    </DialogContent>
  );
}
