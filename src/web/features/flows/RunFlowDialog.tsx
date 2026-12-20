import type { Flow, FlowRun, RoomMessage } from "@shared/contracts";
import { runFlowSchema } from "@shared/contracts";
import { reportsFlowUsage } from "@shared/flow-budget";
import { agentIdsOf, decisionBaseline } from "@shared/flow-graph";
import { expandSubflows } from "@shared/subflows";
import { GitFork } from "lucide-react";
import { useState } from "react";
import { Link, useNavigate } from "react-router";
import { senderName, useDirectory } from "@/features/room/members";
import { api } from "@/lib/api";
import { useCurrentProject } from "@/lib/current-project";
import { applyLocally, useAgents, useEngines, useFlows, useProjects, useRoom } from "@/lib/data";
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
import { Field, fieldControlProps } from "@/ui/field";
import { fieldClass, Input } from "@/ui/input";
import { Textarea } from "@/ui/textarea";

type RunSource =
  | { flow: Flow; baseline?: FlowRun; messages?: never }
  | { flow?: never; baseline?: never; messages: RoomMessage[] };

export function WhatIfButton({ flow, run }: { flow: Flow; run: FlowRun }) {
  const [open, setOpen] = useState(false);
  const eligible = flow.id === run.flowId && decisionBaseline(run, flow.graph);
  if (!eligible && !open) return null;
  return (
    <>
      <Button size="sm" variant="outline" onClick={() => setOpen(true)}>
        <GitFork aria-hidden /> What if…
      </Button>
      {open && <RunFlowDialog open flow={flow} baseline={run} onOpenChange={setOpen} />}
    </>
  );
}

export function RunFlowDialog({
  open,
  onOpenChange,
  ...source
}: RunSource & {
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
      {open && <RunForm {...source} actionGuard={guard} onClose={() => onOpenChange(false)} />}
    </Dialog>
  );
}
function MessagePreview({ messages }: { messages: RoomMessage[] }) {
  const room = useRoom(messages[0]?.roomId).data;
  const directory = useDirectory(room ?? null);
  return (
    <details className="rounded-md border border-border px-3 py-2 text-ui">
      <summary className="cursor-pointer font-medium">
        {messages.length} {messages.length === 1 ? "message" : "messages"} from{" "}
        {room?.name ?? "room"}
      </summary>
      <div className="mt-2 grid max-h-40 gap-2 overflow-auto">
        {messages.map((message) => (
          <blockquote className="whitespace-pre-wrap" key={message.id}>
            <div className="text-meta text-muted-foreground">{senderName(message, directory)}</div>
            {message.text}
          </blockquote>
        ))}
      </div>
    </details>
  );
}

function RunForm({
  flow: preset,
  baseline,
  messages,
  onClose,
  actionGuard: guard,
}: RunSource & {
  onClose: () => void;
  actionGuard: GuardedAction;
}) {
  const projects = useProjects().data ?? [];
  const current = useCurrentProject();
  const navigate = useNavigate();
  const [goal, setGoal] = useState("");
  const [projectId, setProjectId] = useState(baseline?.state.projectId ?? current?.id ?? "");
  const { busy } = guard;
  const agents = useAgents().data ?? [];
  const engines = useEngines().data ?? [];
  const flows = useFlows().data ?? [];
  const [picked, setPicked] = useState<Flow>();
  const choices = messages ? flows.filter((entry) => entry.graph.blocks.length > 0) : [];
  const stale =
    picked &&
    !choices.some((entry) => entry.id === picked.id && entry.revision === picked.revision);
  const flow = stale ? undefined : (preset ?? picked);
  const selectionError = stale
    ? "The flow changed or was deleted. Choose a flow again."
    : undefined;
  const contextHint = "Agents receive the selected messages as context in a new room.";
  const [maxTokens, setMaxTokens] = useState(baseline?.state.budget?.maxTokens?.toString() ?? "");
  const [maxMinutes, setMaxMinutes] = useState(
    baseline?.state.budget?.maxMinutes?.toString() ?? "",
  );
  let tokenProblem: string | null = null;
  if (flow) {
    try {
      const graph = expandSubflows(
        flow.id,
        flow.graph,
        (id) => flows.find((entry) => entry.id === id)?.graph,
      );
      const unsupported = agentIdsOf(graph).some((id) => {
        const agent = agents.find((entry) => entry.id === id);
        const engine = engines.find((entry) => entry.id === agent?.engineId);
        return !engine || !reportsFlowUsage(engine);
      });
      if (unsupported)
        tokenProblem =
          "An engine in this flow does not report per-turn token usage. Token budgets are unavailable.";
    } catch (error) {
      tokenProblem = error instanceof Error ? error.message : String(error);
    }
  }

  const [failure, setFailure] = useState<unknown>(null);
  const races = flow?.graph.blocks.filter((block) => block.type === "race") ?? [];
  const contenders = Math.max(0, ...races.map((block) => block.contenders.length));
  const valid = runFlowSchema.safeParse({
    whatIfOf: baseline?.id,
    goal,
    projectId,
    roomBrief: messages && {
      roomId: messages[0]?.roomId,
      messageIds: messages.map((message) => message.id),
    },
    budget:
      maxTokens || maxMinutes
        ? {
            ...(maxTokens ? { maxTokens: Number(maxTokens) } : {}),
            ...(maxMinutes ? { maxMinutes: Number(maxMinutes) } : {}),
          }
        : undefined,
  });
  function run() {
    if (!valid.success || !flow) return;
    return guard.run(async () => {
      setFailure(null);
      const run = await api.flows.run(flow.id, { ...valid.data, expectedRevision: flow.revision });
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
        <DialogTitle className="break-words">
          {baseline ? "What if…" : preset ? `Run ${preset.name}` : "Run flow from room"}
        </DialogTitle>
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
        {messages && (
          <>
            <MessagePreview messages={messages} />
            {choices.length ? (
              <Field id="room-flow" label="Flow" hint={contextHint} error={selectionError}>
                <select
                  {...fieldControlProps("room-flow", selectionError, contextHint)}
                  className={`${fieldClass} h-9 min-w-0 px-2`}
                  value={flow?.id ?? ""}
                  disabled={busy}
                  onChange={(event) => {
                    setPicked(choices.find((entry) => entry.id === event.target.value));
                    setFailure(null);
                  }}
                >
                  <option value="">Choose a saved flow</option>
                  {choices.map((entry) => (
                    <option key={entry.id} value={entry.id}>
                      {entry.name}
                    </option>
                  ))}
                </select>
              </Field>
            ) : (
              <Button asChild variant="outline">
                <Link to="/flows">Create a flow first</Link>
              </Button>
            )}
          </>
        )}
        {baseline && (
          <div className="grid gap-1 rounded-md bg-surface-2 p-3 text-ui">
            <h3 className="font-medium">Original question</h3>
            <p className="max-h-28 overflow-auto whitespace-pre-wrap text-muted-foreground">
              {baseline.state.goal}
            </p>
          </div>
        )}
        <Field
          id="flow-goal"
          label={baseline ? "What changes?" : "Goal"}
          hint={
            baseline
              ? "A new room starts with the question and your change. Previous answers and messages stay out."
              : undefined
          }
        >
          <Textarea
            id="flow-goal"
            aria-describedby={baseline ? "flow-goal-hint" : undefined}
            value={goal}
            rows={4}
            disabled={busy}
            onChange={(event) => setGoal(event.target.value)}
            placeholder={
              baseline
                ? "For example, the public API must stay compatible."
                : "What should the crew do?"
            }
          />
        </Field>
        <Field id="flow-project" label="Project">
          <select
            id="flow-project"
            className={`${fieldClass} h-9 min-w-0 px-2`}
            value={projectId}
            disabled={busy || !!baseline}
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
        <Field
          id="flow-tokens"
          label="Token budget (optional)"
          hint={
            tokenProblem ??
            "Only tokens reported by the engine count. Retry raises a reached limit by this amount."
          }
        >
          <Input
            id="flow-tokens"
            type="number"
            min={1}
            max={1_000_000_000}
            step={1}
            value={maxTokens}
            disabled={busy || !flow || (tokenProblem !== null && !maxTokens)}
            onChange={(event) => setMaxTokens(event.target.value)}
          />
        </Field>
        <Field
          id="flow-minutes"
          label="Time budget in minutes (optional)"
          hint="Wall time, including approval waits. Retry grants this much more time."
        >
          <Input
            id="flow-minutes"
            type="number"
            min={0.01}
            max={525600}
            step="any"
            value={maxMinutes}
            disabled={busy}
            onChange={(event) => setMaxMinutes(event.target.value)}
          />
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
          <Button
            type="submit"
            disabled={busy || !flow || !valid.success || (!!maxTokens && tokenProblem !== null)}
          >
            {busy ? "Starting…" : "Run"}
          </Button>
        </DialogFooter>
      </form>
    </DialogContent>
  );
}
