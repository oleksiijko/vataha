import type { Agent, Task } from "@shared/contracts";
import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { AgentPicker } from "@/features/agents/AgentPicker";
import { AgentSummary } from "@/features/agents/AgentSummary";
import { api } from "@/lib/api";
import { applyLocally, reloadAfterConflict, STATE_KEY, useAgents, useEngines } from "@/lib/data";
import { useGuardedAction } from "@/lib/guarded-action";
import { Button } from "@/ui/button";
import { ConfirmDialog } from "@/ui/confirm-dialog";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/ui/dialog";
import { AgentAvatar } from "@/ui/identity";
import { Truncated } from "@/ui/layout";
import { turnRunning } from "./transcript";

interface TaskLaunchProps {
  task: Task;
  agent: Agent | null;
}

export function TaskLaunchButton({ task, agent }: TaskLaunchProps) {
  const [open, setOpen] = useState(false);
  const engines = useEngines().data ?? [];
  const settings = task.launch ?? agent;
  if (!settings) return null;
  const engine =
    task.launch?.engineLabel ??
    engines.find((entry) => entry.id === settings.engineId)?.label ??
    settings.engineId;
  const description = [
    settings.name ?? "Previous agent",
    engine,
    task.launch
      ? `Model: ${task.launch.effectiveModel ?? "unknown"}`
      : (settings.model ?? "Engine default"),
    task.launch ? `Mode: ${task.launch.effectiveMode ?? "unknown"}` : settings.engineMode,
    settings.autonomy === "free" ? "Works freely" : "Asks first",
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <>
      <Button
        variant="ghost"
        size="sm"
        aria-label="Launch settings"
        title={description}
        className="h-7 min-w-0 max-w-full gap-1.5 px-1.5 text-meta text-muted-foreground"
        onClick={() => setOpen(true)}
      >
        {settings.color && (
          <AgentAvatar name={settings.name ?? "Previous agent"} color={settings.color} size="sm" />
        )}
        <Truncated>{description}</Truncated>
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-h-[85dvh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Launch settings</DialogTitle>
            <DialogDescription className="sr-only">The settings this task uses.</DialogDescription>
          </DialogHeader>
          <TaskLaunchDetails task={task} agent={agent} />
        </DialogContent>
      </Dialog>
    </>
  );
}

export function TaskLaunchDetails({ task, agent }: TaskLaunchProps) {
  const engines = useEngines().data ?? [];
  const agents = useAgents().data ?? [];
  const [choosing, setChoosing] = useState(false);
  const queryClient = useQueryClient();
  const guard = useGuardedAction();
  const [confirming, setConfirming] = useState<Agent | null>(null);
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
          onClick={() => setConfirming(agent)}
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
            onChange={(_id, selected) => setConfirming(selected)}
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
        onConfirm={async () => {
          if (!confirming || !launch) return;
          try {
            const updated = await api.tasks.refreshLaunch(task.id, {
              expectedSessionId: launch.sessionId,
              agentId: confirming.id,
              expectedRevision: confirming.revision,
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
          The next message starts a new session in the same workspace. Earlier history and held
          messages stay with the task.
        </p>
        {confirming && (
          <AgentSummary
            settings={confirming}
            engine={engines.find((entry) => entry.id === confirming.engineId)}
          />
        )}
      </ConfirmDialog>
    </div>
  );
}
