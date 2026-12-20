import type { Agent, Task } from "@shared/contracts";
import { SUMMARY_MAX } from "@shared/limits";
import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { AgentPicker } from "@/features/agents/AgentPicker";
import { AgentSummary } from "@/features/agents/AgentSummary";
import { autonomyLabel, DRIVER_LABEL } from "@/features/settings/engine-status";
import { api } from "@/lib/api";
import { applyLocally, reloadAfterConflict, STATE_KEY, useAgents, useEngines } from "@/lib/data";
import { useGuardedAction } from "@/lib/guarded-action";
import { type ItemsView, taskItemsKey } from "@/lib/items";
import { Button } from "@/ui/button";
import { ConfirmDialog } from "@/ui/confirm-dialog";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/ui/dialog";
import { Field, fieldControlProps } from "@/ui/field";
import { AgentAvatar } from "@/ui/identity";
import { Truncated } from "@/ui/layout";
import { Textarea } from "@/ui/textarea";
import { turnRunning } from "./transcript";

interface TaskLaunchProps {
  task: Task;
  agent: Agent | null;
  chooseAgent?: boolean;
  compact?: boolean;
}

export function TaskLaunchButton({ task, agent, chooseAgent, compact }: TaskLaunchProps) {
  const [open, setOpen] = useState(false);
  const engines = useEngines().data ?? [];
  const settings = task.launch ?? agent;
  if (!settings) return null;
  const selected = engines.find((entry) => entry.id === settings.engineId);
  const engine = task.launch?.engineLabel ?? selected?.label ?? settings.engineId;
  const driver = task.launch ? task.launch.driver : selected?.driver;
  const name = settings.name ?? "Previous agent";
  const description = [
    name,
    engine === name ? null : engine,
    autonomyLabel(settings.autonomy, driver),
  ];
  if (!task.launch) {
    description.push(settings.model ?? "Engine default", settings.engineMode);
  } else if (driver === "exec") {
    description.push(DRIVER_LABEL.exec);
  } else {
    description.push(
      `Model: ${task.launch.effectiveModel ?? "unknown"}`,
      `Mode: ${task.launch.effectiveMode ?? "unknown"}`,
    );
  }
  return (
    <>
      {chooseAgent ? (
        <Button
          size="sm"
          variant="outline"
          onClick={() => setOpen(true)}
          disabledReason={
            turnRunning(task) ? "Wait for the turn to finish or stop it first." : undefined
          }
        >
          Change agent
        </Button>
      ) : (
        <Button
          variant="ghost"
          size="sm"
          aria-label="Launch settings"
          className="h-7 min-w-0 max-w-full shrink gap-1.5 px-1.5 text-meta text-muted-foreground"
          onClick={() => setOpen(true)}
        >
          {settings.color && <AgentAvatar name={name} color={settings.color} size="sm" />}
          <Truncated>{compact ? name : description.filter(Boolean).join(" · ")}</Truncated>
        </Button>
      )}
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-h-[85dvh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Launch settings</DialogTitle>
            <DialogDescription className="sr-only">The settings this task uses.</DialogDescription>
          </DialogHeader>
          <TaskLaunchDetails task={task} agent={agent} chooseAgent={chooseAgent} />
        </DialogContent>
      </Dialog>
    </>
  );
}

export function TaskLaunchDetails({ task, agent, chooseAgent }: TaskLaunchProps) {
  const engines = useEngines().data ?? [];
  const agents = useAgents().data ?? [];
  const [choosing, setChoosing] = useState(chooseAgent ?? false);
  const queryClient = useQueryClient();
  const guard = useGuardedAction();
  const [confirming, setConfirming] = useState<{
    agent: Agent;
    sessionId: string;
    reply: string;
    handoff: string;
  } | null>(null);
  const handoffId = `handoff-context-${task.id}`;
  const handoff = confirming?.handoff.trim() ?? "";
  const error =
    handoff.length > SUMMARY_MAX
      ? `Shorten the context to ${SUMMARY_MAX} characters. You have ${handoff.length}.`
      : undefined;
  const launch = task.launch;
  const settings = launch ?? agent;
  const engine = engines.find((entry) => entry.id === settings?.engineId);
  const changed =
    launch &&
    agent &&
    (launch.agentId !== agent.id ||
      (launch.agentRevision !== null
        ? launch.agentRevision !== agent.revision
        : launch.engineId !== agent.engineId ||
          launch.model !== agent.model ||
          launch.engineMode !== agent.engineMode ||
          (launch.instructions !== null && launch.instructions !== agent.instructions)) ||
      (launch.driver !== null && launch.driver !== engine?.driver));
  function review(selected: Agent) {
    if (!launch) return;
    const view = queryClient.getQueryData<ItemsView>(taskItemsKey(task.id));
    const reply = view?.items.findLast(
      (item) =>
        item.sessionId === launch.sessionId &&
        item.kind === "agent_message" &&
        !item.nativeSessionId &&
        item.text.trim(),
    );
    setConfirming({
      agent: selected,
      sessionId: launch.sessionId,
      reply: reply?.kind === "agent_message" ? reply.text : "",
      handoff: "",
    });
  }
  if (!settings)
    return <p className="text-ui text-muted-foreground">Choose an agent before starting.</p>;
  return (
    <div className="min-w-0 space-y-3">
      <p className="text-meta text-muted-foreground">
        {launch
          ? "Started with · frozen for this session"
          : "Follows the agent until the first run"}
      </p>
      <AgentSummary settings={settings} engine={engine} />
      {launch && !agent && (
        <p className="text-ui text-muted-foreground">
          The agent was deleted. These launch settings are retained.
        </p>
      )}
      {changed && (
        <p role="status" className="text-ui">
          The agent's current settings have changed.
        </p>
      )}
      {task.refreshLaunch ? (
        <p role="status" className="text-ui">
          The next run will use the approved settings. Further edits require approval again.
        </p>
      ) : null}
      {(changed || task.refreshLaunch) &&
      agent &&
      task.archivedAt === null &&
      task.parentTaskId === null ? (
        <Button
          variant="outline"
          className="h-auto w-full whitespace-normal py-2"
          disabled={turnRunning(task) || guard.busy}
          onClick={() => review(agent)}
        >
          Use the agent's current settings on the next run
        </Button>
      ) : null}
      {launch &&
        !task.refreshLaunch &&
        task.archivedAt === null &&
        task.parentTaskId === null &&
        (choosing ? (
          <AgentPicker
            id={`handover-agent-${task.id}`}
            label="Agent for the next run"
            agents={agents}
            value={agent?.id ?? ""}
            disabled={turnRunning(task) || guard.busy}
            projectId={task.projectId}
            onChange={(_id, selected) => review(selected)}
          />
        ) : (
          <Button
            variant="ghost"
            disabled={turnRunning(task) || guard.busy}
            onClick={() => setChoosing(true)}
          >
            Change agent for the next run…
          </Button>
        ))}
      <ConfirmDialog
        open={confirming !== null}
        onOpenChange={(open) => !open && setConfirming(null)}
        title="Use current settings on the next run?"
        confirmLabel="Use current settings"
        actionGuard={guard}
        disabled={!!error}
        onConfirm={async () => {
          if (!confirming || !launch) return;
          try {
            const updated = await api.tasks.refreshLaunch(task.id, {
              expectedSessionId: confirming.sessionId,
              agentId: confirming.agent.id,
              expectedRevision: confirming.agent.revision,
              handoff: handoff || undefined,
            });
            applyLocally({ t: "task.updated", task: updated });
            setConfirming(null);
          } catch (error) {
            await reloadAfterConflict(error, queryClient, { queryKey: STATE_KEY });
            throw error;
          }
        }}
      >
        <p>
          The next message starts a new session in this workspace. The agent gets the task prompt,
          queued messages and any context you include below.
        </p>
        {confirming && (
          <>
            <AgentSummary
              settings={confirming.agent}
              engine={engines.find((entry) => entry.id === confirming.agent.engineId)}
            />
            {task.refreshLaunch && (
              <p>
                Confirming again replaces any previous handoff context, even if you leave this
                blank.
              </p>
            )}
            <Field id={handoffId} label="Handoff context" labelNote="optional" error={error}>
              <Textarea
                {...fieldControlProps(handoffId, error)}
                className="max-h-36 resize-y"
                placeholder="Decisions, open questions or next steps"
                value={confirming.handoff}
                disabled={guard.busy}
                onChange={(event) => setConfirming({ ...confirming, handoff: event.target.value })}
              />
            </Field>
            {confirming.reply && !confirming.handoff && (
              <Button
                className="justify-self-start"
                size="sm"
                variant="outline"
                disabled={guard.busy}
                onClick={() => setConfirming({ ...confirming, handoff: confirming.reply })}
              >
                Use last reply
              </Button>
            )}
          </>
        )}
      </ConfirmDialog>
    </div>
  );
}
