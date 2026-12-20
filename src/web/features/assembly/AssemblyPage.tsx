import type { Assembly, AssemblyPatch, Task, UpdateAssemblyBase } from "@shared/contracts";
import { useMutation } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { Link, useSearchParams } from "react-router";
import { Callout, SettingGroup, SettingRow } from "@/features/settings/parts";
import { useTaskActions } from "@/features/task/actions";
import { ChangesTab } from "@/features/task/Inspector";
import { TaskHeader } from "@/features/task/TaskHeader";
import { api } from "@/lib/api";
import { useAssembly, useLandings } from "@/lib/assemblies";
import {
  applyLocally,
  queryClient,
  reloadAfterConflict,
  useProjects,
  useStateQuery,
} from "@/lib/data";
import { describeFailure } from "@/lib/failure";
import { Badge } from "@/ui/badge";
import { Button } from "@/ui/button";
import { ConfirmDialog } from "@/ui/confirm-dialog";
import { CopyButton } from "@/ui/copy-button";
import { DropdownMenuItem, DropdownMenuSeparator } from "@/ui/dropdown-menu";
import { FailureMessage, toastFailure } from "@/ui/failure";
import { Hint } from "@/ui/help";
import { InlineCode } from "@/ui/inline-code";
import { Truncated } from "@/ui/layout";
import { ListSkeleton } from "@/ui/states";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/ui/tabs";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/ui/tooltip";
import { ContractEditor } from "./ContractEditor";
import { FinishDialog } from "./FinishDialog";
import { CheckTail, LandingLog } from "./LandingLog";
import { LANDING_STATUS, readyToFinish } from "./model";
import { PartsList } from "./PartsList";
import { type PartActions, usePartActions } from "./part-actions";

export function AssemblyPage({ task, onClose }: { task: Task; onClose?: () => void }) {
  const query = useAssembly(task.id);
  const assembly = query.data;
  const partActions = usePartActions(task.id);
  const submitting = useRef(false);
  const menuTrigger = useRef<HTMLButtonElement>(null);
  const [updatingBase, setUpdatingBase] = useState<UpdateAssemblyBase | null>(null);
  const actions = useTaskActions(task);
  const project = useProjects().data?.find((entry) => entry.id === task.projectId) ?? null;
  const [params, setParams] = useSearchParams();
  const [tab, setTab] = useState("integration");
  const readOnly = task.archivedAt !== null || task.status === "done";
  const finishOpen = params.get("finish") === "1";
  const setFinishOpen = (open: boolean) =>
    setParams(
      (current) => {
        const next = new URLSearchParams(current);
        if (open) next.set("finish", "1");
        else next.delete("finish");
        return next;
      },
      { replace: true },
    );
  const mutation = useMutation({
    mutationFn: (change: AssemblyPatch | UpdateAssemblyBase) =>
      "expectedTip" in change
        ? api.assemblies.updateBase(task.id, change)
        : api.assemblies.update(task.id, change),
    onSuccess: (updated) => applyLocally({ t: "assembly.updated", assembly: updated }),
    onError: (error) => reloadAfterConflict(error, queryClient, {}),
    onSettled: () => {
      submitting.current = false;
    },
  });
  const update = (patch: Omit<AssemblyPatch, "expectedRevision">) => {
    if (!assembly || submitting.current) return;
    submitting.current = true;
    mutation.mutate(
      { ...patch, expectedRevision: assembly.revision },
      { onError: (error) => toastFailure("Could not update integration", error) },
    );
  };
  const ready = assembly && readyToFinish(assembly);
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <TaskHeader
        task={task}
        onBack={onClose}
        agent={null}
        project={project}
        actions={actions}
        forward={null}
        inspectorOpen={false}
        onToggleInspector={() => setTab("changes")}
        showInspector={false}
        menuTriggerRef={menuTrigger}
        primaryAction={
          assembly && !readOnly ? (
            <Tooltip>
              <TooltipTrigger asChild>
                <span tabIndex={ready ? undefined : 0}>
                  <Button
                    disabled={!ready || mutation.isPending}
                    onClick={() => setFinishOpen(true)}
                  >
                    Finish
                  </Button>
                </span>
              </TooltipTrigger>
              {!ready && (
                <TooltipContent>Every part must land or be excluded first.</TooltipContent>
              )}
            </Tooltip>
          ) : undefined
        }
        menuItems={
          assembly && !readOnly ? (
            <>
              <DropdownMenuItem
                disabled={mutation.isPending}
                onSelect={() => update({ paused: !assembly.paused })}
              >
                {assembly.paused ? "Resume integration" : "Pause integration"}
              </DropdownMenuItem>
              <DropdownMenuItem
                disabled={mutation.isPending}
                onSelect={() =>
                  setUpdatingBase({
                    expectedRevision: assembly.revision,
                    expectedTip: assembly.verifiedTip,
                  })
                }
              >
                Update from {assembly.baseBranch}
              </DropdownMenuItem>
              {assembly.checksMode === "combined" && assembly.tipCheck.status === "failed" && (
                <DropdownMenuItem
                  disabled={mutation.isPending}
                  onSelect={() => update({ checksMode: "none" })}
                >
                  Start without combined checks
                </DropdownMenuItem>
              )}
              {assembly.checksMode === "none" && (
                <DropdownMenuItem
                  disabled={mutation.isPending}
                  onSelect={() => update({ checksMode: "combined" })}
                >
                  Use combined checks
                </DropdownMenuItem>
              )}
              <DropdownMenuSeparator />
            </>
          ) : undefined
        }
      />
      {query.isPending && !assembly && (
        <div className="p-4">
          <ListSkeleton rows={6} />
          <ListSkeleton rows={3} />
        </div>
      )}
      {query.error && (
        <div role="alert" className="m-4 grid gap-3 text-ui">
          <FailureMessage failure={describeFailure(query.error)} />
          <Button variant="outline" className="w-fit" onClick={() => void query.refetch()}>
            Load integration again
          </Button>
        </div>
      )}
      {assembly && (
        <Tabs value={tab} onValueChange={setTab} className="flex min-h-0 min-w-0 flex-1 flex-col">
          <TabsList aria-label="Assembly views" className="shrink-0 gap-3 px-4 md:px-6">
            <TabsTrigger value="integration">Integration</TabsTrigger>
            <TabsTrigger value="changes">Combined changes</TabsTrigger>
            <TabsTrigger value="contract">Contract</TabsTrigger>
          </TabsList>
          <div className="min-h-0 flex-1 overflow-y-auto">
            <TabsContent value="integration" className="mx-auto max-w-5xl p-4 md:p-6">
              <Integration assembly={assembly} readOnly={readOnly} partActions={partActions} />
            </TabsContent>
            <TabsContent value="changes" className="mx-auto max-w-5xl p-4 md:p-6">
              <ChangesTab task={task} />
            </TabsContent>
            <TabsContent
              value="contract"
              forceMount
              hidden={tab !== "contract"}
              className="mx-auto max-w-3xl p-4 md:p-6"
            >
              <ContractEditor assembly={assembly} readOnly={readOnly} />
            </TabsContent>
          </div>
        </Tabs>
      )}
      {assembly && (
        <ConfirmDialog
          open={updatingBase !== null}
          onOpenChange={(open) => {
            if (!open) setUpdatingBase(null);
          }}
          title={`Update from ${assembly.baseBranch}?`}
          confirmLabel={`Update from ${assembly.baseBranch}`}
          disabled={readOnly || mutation.isPending}
          onFocusLost={() => {
            if (!menuTrigger.current?.isConnected) return false;
            menuTrigger.current.focus();
            return true;
          }}
          onConfirm={async () => {
            if (submitting.current || !updatingBase) return;
            submitting.current = true;
            await mutation.mutateAsync(updatingBase);
          }}
        >
          <p>
            Merge <code className="font-mono break-all">{assembly.baseBranch}</code> into{" "}
            <code className="font-mono break-all">{assembly.integrationBranch}</code> and run the
            checks.
          </p>
          <p>A paused integration queues this update until resumed.</p>
        </ConfirmDialog>
      )}
      {assembly && !readOnly && (
        <FinishDialog assembly={assembly} open={finishOpen} onOpenChange={setFinishOpen} />
      )}
    </div>
  );
}

function Integration({
  assembly,
  readOnly,
  partActions,
}: {
  assembly: Assembly;
  readOnly: boolean;
  partActions: PartActions;
}) {
  const state = useStateQuery().data;
  const log = useLandings(assembly.taskId);
  const roomId = state?.tasks.find((task) => task.id === assembly.taskId)?.roomId;
  const baseUpdate = log.data?.landings.find((landing) => landing.kind === "base");
  const partName = (id: string) =>
    state?.tasks.find((task) => task.id === id)?.title ?? "Removed part";
  const checkOutputs = [...new Set(assembly.parts.flatMap((part) => part.checkOutputs))];
  const asksFirst = assembly.parts.some((part) => {
    const task = state?.tasks.find((entry) => entry.id === part.taskId);
    const agent = state?.agents.find((entry) => entry.id === task?.agentId);
    return (
      agent?.autonomy === "ask" &&
      state?.engines.some((engine) => engine.id === agent.engineId && engine.driver === "acp")
    );
  });
  const check = assembly.tipCheck;
  const checkLabel = {
    passed: "Checks passed",
    failed: "Checks failed",
    running: "Checks running",
    none: "Not checked",
  }[check.status];
  const checkTone = {
    passed: "success",
    failed: "danger",
    running: "info",
    none: "outline",
  } as const;
  return (
    <div className="grid min-w-0 grid-cols-1 gap-6">
      {assembly.paused && (
        <Callout tone="neutral">
          <p className="font-medium">Integration paused</p>
          <p>Landings wait and syncs stop; parts keep working.</p>
        </Callout>
      )}
      {assembly.checksMode === "none" || check.status === "none" ? (
        <Callout tone="neutral">
          No check command — combined code is merged but not verified.
        </Callout>
      ) : null}
      {check.status === "failed" && (
        <Callout tone="danger">
          The tip checks failed. Read the check output, or choose “Start without combined checks” in
          More actions.
        </Callout>
      )}
      <section aria-labelledby="verified-tip" className="min-w-0">
        <div className="mb-3 flex items-center gap-2">
          <h2 id="verified-tip" className="text-title-sm">
            Verified tip
          </h2>
          <Hint label="About the verified tip">
            Only a successful landing moves this branch. With combined checks off, merged code is
            not verified.
          </Hint>
        </div>
        <SettingGroup>
          <SettingRow
            label={
              <span className="flex flex-wrap items-center gap-2">
                <code className="font-mono text-mono">{assembly.verifiedTip.slice(0, 12)}</code>
                <CopyButton text={assembly.verifiedTip} label="Copy verified tip" />
              </span>
            }
            description={
              <Truncated className="font-mono text-mono">{assembly.integrationBranch}</Truncated>
            }
          >
            <Badge variant={checkTone[check.status]}>{checkLabel}</Badge>
          </SettingRow>
          <div className="flex min-w-0 items-center gap-2 py-3 text-meta">
            <span className="shrink-0 text-muted-foreground">Folder</span>
            <Truncated className="min-w-0 flex-1 font-mono text-mono">{assembly.folder}</Truncated>
            <CopyButton text={assembly.folder} label="Copy integration folder" />
          </div>
        </SettingGroup>
        {check.summary && (
          <details className="mt-2 text-meta">
            <summary className="w-fit cursor-pointer">Tip check output</summary>
            <CheckTail text={check.summary} />
          </details>
        )}
        {baseUpdate && (
          <div className="mt-3 grid gap-1 text-ui" role="status">
            <p className="flex flex-wrap items-center gap-2">
              Update from <bdi>{assembly.baseBranch}</bdi>
              <Badge variant={LANDING_STATUS[baseUpdate.status].tone}>
                {LANDING_STATUS[baseUpdate.status].label}
              </Badge>
            </p>
            {baseUpdate.detail && (
              <p>
                <InlineCode text={baseUpdate.detail} copy />
              </p>
            )}
          </div>
        )}
      </section>
      <PartsList assembly={assembly} readOnly={readOnly} actions={partActions} />
      {assembly.overlaps.length > 0 && (
        <Callout tone="warning">
          {assembly.overlaps.map((overlap) => (
            <p key={`${overlap.partA}-${overlap.partB}-${overlap.path}`} className="break-words">
              <bdi>{partName(overlap.partA)}</bdi> and <bdi>{partName(overlap.partB)}</bdi> both
              change <code className="font-mono text-mono">{overlap.path}</code> — agree in the room
              who owns it.
            </p>
          ))}
        </Callout>
      )}
      {checkOutputs.length > 0 && (
        <Callout tone="neutral">
          <p className="break-words">
            The check command leaves{" "}
            {checkOutputs.map((path, index) => (
              <span key={path}>
                {index > 0 && ", "}
                <code className="font-mono text-mono">{path}</code>
              </span>
            ))}{" "}
            — add {checkOutputs.length === 1 ? "it" : "them"} to .gitignore.
          </p>
        </Callout>
      )}
      {asksFirst && (
        <p className="text-meta text-muted-foreground">
          Parts set to “Ask first” still ask before commands and edits.
        </p>
      )}
      {roomId && (
        <Button variant="outline" className="w-fit" asChild>
          <Link to={`/rooms/${roomId}`}>Open room</Link>
        </Button>
      )}
      <LandingLog query={log} baseBranch={assembly.baseBranch} />
    </div>
  );
}
