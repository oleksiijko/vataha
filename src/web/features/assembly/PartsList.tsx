import type { Assembly, AssemblyPart, Task } from "@shared/contracts";
import { useMutation } from "@tanstack/react-query";
import { EllipsisIcon } from "lucide-react";
import { useRef, useState } from "react";
import { Link } from "react-router";
import { Callout } from "@/features/settings/parts";
import { ApiError, api } from "@/lib/api";
import { useAllTasks } from "@/lib/data";
import { describeFailure } from "@/lib/failure";
import { useKeepFocus } from "@/lib/keep-focus";
import { Button } from "@/ui/button";
import { Checkbox } from "@/ui/checkbox";
import { ConfirmDialog } from "@/ui/confirm-dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/ui/dropdown-menu";
import { FailureMessage } from "@/ui/failure";
import { IconButton } from "@/ui/icon-button";
import { InlineCode } from "@/ui/inline-code";
import { Truncated } from "@/ui/layout";
import { DroppedCode } from "./LandingLog";
import { landedCount } from "./model";
import { PartStatus } from "./PartStatus";

import type { PartAction, PartActions } from "./part-actions";

export function PartsList({
  assembly,
  readOnly,
  actions,
}: {
  assembly: Assembly;
  readOnly: boolean;
  actions: PartActions;
}) {
  const tasks = useAllTasks().data ?? [];
  const list = useRef<HTMLUListElement>(null);
  const restoreFocus = useKeepFocus(list);
  return (
    <section aria-labelledby="assembly-parts" className="min-w-0">
      <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
        <h2 id="assembly-parts" className="text-title-sm">
          Parts
        </h2>
        <span className="text-meta text-muted-foreground">{landedCount(assembly.parts)}</span>
      </div>
      {assembly.parts.length === 0 && (
        <p className="py-4 text-ui text-muted-foreground">No parts remain in this integration.</p>
      )}
      <ul ref={list} className="divide-y divide-border rounded-lg border border-border">
        {assembly.parts.map((part) => (
          <PartRow
            key={part.taskId}
            part={part}
            assembly={assembly}
            actions={actions}
            tasks={tasks}
            readOnly={readOnly}
            restoreFocus={restoreFocus}
          />
        ))}
      </ul>
    </section>
  );
}

function PartRow({
  part,
  assembly,
  actions,
  tasks,
  readOnly,
  restoreFocus,
}: {
  part: AssemblyPart;
  assembly: Assembly;
  actions: PartActions;
  tasks: Task[];
  readOnly: boolean;
  restoreFocus: () => boolean;
}) {
  const revision = assembly.revision;
  const task = tasks.find((entry) => entry.id === part.taskId);
  const title = task?.title ?? part.lastLanding?.partTitle ?? "Removed part";
  const name = (id: string) => tasks.find((entry) => entry.id === id)?.title ?? "Removed part";
  const [excluding, setExcluding] = useState<number | null>(null);
  const menuTrigger = useRef<HTMLButtonElement>(null);
  const [acknowledged, setAcknowledged] = useState<string | null>(null);
  const consentKey = `${part.lastLanding?.id}:${part.lastLanding?.revision}:${part.lastLanding?.partHead}`;
  const perform = (action: PartAction | Parameters<typeof api.assemblies.partAction>[2]) =>
    actions.perform(
      part.taskId,
      typeof action === "string"
        ? { action, consent: { expectedRevision: revision, expectedTip: assembly.verifiedTip } }
        : action,
    );
  const [adopting, setAdopting] = useState(false);
  const branchPreview = useMutation({
    mutationFn: () => api.assemblies.previewAdoptBranch(assembly.taskId, part.taskId),
  });
  const branchChanged =
    branchPreview.data &&
    (branchPreview.data.expectedRevision !== revision ||
      branchPreview.data.expectedTip !== assembly.verifiedTip);
  const actionState = actions.states[part.taskId];
  const unavailable = readOnly || part.excluded || task?.archivedAt !== null;
  const busy = actionState?.busy ?? false;
  const resolution = part.state === "held" && part.lastLanding?.status === "held_resolution";
  const refusalReason = part.lastLanding?.refusalReason;
  const detail =
    task?.attention?.kind === "landing" ? task.attention.detail : part.lastLanding?.detail;
  return (
    <li
      data-focus-row={part.taskId}
      data-testid={`part-${part.taskId}`}
      className="grid min-w-0 grid-cols-1 gap-2 p-3"
    >
      <div className="flex min-w-0 items-start justify-between gap-2">
        <div className="grid min-w-0 gap-1.5">
          <Link
            to={`/tasks/${part.taskId}`}
            className="min-w-0 w-fit max-w-full font-medium text-ui hover:underline"
          >
            <Truncated>
              <bdi>{title}</bdi>
            </Truncated>
          </Link>
          <div className="flex flex-wrap items-center gap-2">
            <PartStatus state={part.state} />
            <span className="text-meta text-muted-foreground">
              {part.pendingCommits} {part.pendingCommits === 1 ? "commit" : "commits"} not landed
            </span>
          </div>
        </div>
        {!unavailable && (
          <DropdownMenu
            onOpenChange={(open) => {
              // Pointer opening skips trigger focus; remember its row before entering the portal.
              if (open) menuTrigger.current?.focus();
            }}
          >
            <DropdownMenuTrigger asChild>
              <IconButton ref={menuTrigger} label={`Actions for ${title}`} size="icon-sm">
                <EllipsisIcon />
              </IconButton>
            </DropdownMenuTrigger>
            <DropdownMenuContent
              align="end"
              onCloseAutoFocus={(event) => {
                if (!menuTrigger.current?.isConnected) {
                  event.preventDefault();
                  restoreFocus();
                }
              }}
            >
              <DropdownMenuItem
                disabled={busy || part.state === "landing" || part.state === "queued"}
                onSelect={() => void perform("land")}
              >
                Land now
              </DropdownMenuItem>
              {refusalReason === "rewritten_history" && (
                <DropdownMenuItem disabled={busy} onSelect={() => void perform("reland")}>
                  Re-land
                </DropdownMenuItem>
              )}
              {refusalReason === "branch_drift" && (
                <DropdownMenuItem
                  disabled={busy}
                  onSelect={() => {
                    setAdopting(true);
                    branchPreview.reset();
                    branchPreview.mutate();
                  }}
                >
                  Adopt branch
                </DropdownMenuItem>
              )}
              <DropdownMenuItem disabled={busy} onSelect={() => setExcluding(revision)}>
                Exclude part…
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </div>
      {part.state === "waiting" && (
        <p className="text-meta text-muted-foreground">
          Waiting for {part.waitingFor.map(name).join(", ")}
        </p>
      )}
      {part.state === "blocked" && (
        <div className="grid gap-2">
          {part.removedDependencies.map((dependency) => (
            <div key={dependency.taskId} className="flex flex-wrap items-center gap-2 text-meta">
              <span>
                Blocked: <bdi>{dependency.title}</bdi> was removed.
              </span>
              {!unavailable && (
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={busy}
                  onClick={() =>
                    void perform({
                      expectedRevision: revision,
                      dependsOn: part.dependsOn.filter((id) => id !== dependency.taskId),
                    })
                  }
                >
                  Remove dependency<span className="sr-only"> {dependency.title}</span>
                </Button>
              )}
            </div>
          ))}
          {!unavailable && (
            <Button
              className="w-fit"
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() => void perform("start-anyway")}
            >
              Start anyway
            </Button>
          )}
        </div>
      )}
      {detail && (
        <p className="text-ui break-words">
          <InlineCode text={detail} copy />
        </p>
      )}
      {resolution && (
        <Callout tone="warning">
          <p className="font-medium">Review the resolution</p>
          {part.lastLanding && part.lastLanding.droppedLines.length > 0 ? (
            <DroppedCode entries={part.lastLanding.droppedLines} />
          ) : (
            <p>
              Git could not identify the dropped lines. Review the part's changes before approving.
            </p>
          )}
          {part.lastLanding?.droppedLinesTruncated && (
            <div className="mt-2 grid gap-2">
              <p>{part.lastLanding.droppedLinesOmitted} dropped lines are not shown.</p>
              <label htmlFor={`dropped-${part.taskId}`} className="flex items-start gap-2 text-ui">
                <Checkbox
                  id={`dropped-${part.taskId}`}
                  checked={acknowledged === consentKey}
                  onCheckedChange={(checked) =>
                    setAcknowledged(checked === true ? consentKey : null)
                  }
                />
                <span>
                  I have seen that {part.lastLanding.droppedLinesOmitted} lines are not shown
                </span>
              </label>
            </div>
          )}
          {!unavailable && (
            <Button
              className="mt-2 w-fit"
              variant="outline"
              size="sm"
              disabled={
                busy ||
                !part.lastLanding?.partHead ||
                (part.lastLanding.droppedLinesTruncated && acknowledged !== consentKey)
              }
              onClick={() => {
                const held = part.lastLanding;
                if (held?.partHead)
                  void perform({ approve: { landingId: held.id, partHead: held.partHead } });
              }}
            >
              {busy ? "Approving…" : "Approve resolution"}
            </Button>
          )}
        </Callout>
      )}
      {Boolean(actionState?.error) && excluding === null && (
        <div role="alert" className="text-ui text-danger-foreground">
          <FailureMessage failure={describeFailure(actionState?.error)} />
        </div>
      )}
      <ConfirmDialog
        open={adopting}
        onOpenChange={setAdopting}
        title="Adopt branch?"
        confirmLabel="Adopt branch"
        disabled={
          !branchPreview.data ||
          branchPreview.isPending ||
          Boolean(branchPreview.error) ||
          Boolean(branchChanged) ||
          busy
        }
        onConfirm={async () => {
          if (!branchPreview.data || branchChanged)
            throw new ApiError(409, "The part changed. Close and review Adopt branch again.");
          const result = await perform({ adopt: branchPreview.data });
          if (!result.ok) throw result.error;
        }}
      >
        {branchPreview.isPending && <p role="status">Reading the part's branch…</p>}
        {branchPreview.error && <FailureMessage failure={describeFailure(branchPreview.error)} />}
        {branchPreview.data && (
          <p>
            Use <code className="font-mono break-all">{branchPreview.data.expectedBranch}</code> at{" "}
            <code className="font-mono break-all">{branchPreview.data.partHead}</code> for this
            part.
          </p>
        )}
        {branchChanged && (
          <p role="alert">The integration changed. Close and review Adopt branch again.</p>
        )}
      </ConfirmDialog>
      <ConfirmDialog
        open={excluding !== null}
        onOpenChange={(open) => {
          if (!open) setExcluding(null);
        }}
        title={`Exclude ${title}?`}
        confirmLabel="Exclude part"
        onFocusLost={() => {
          if (menuTrigger.current?.isConnected) {
            menuTrigger.current.focus();
            return true;
          }
          return restoreFocus();
        }}
        onConfirm={async () => {
          if (excluding === null) return;
          const result = await perform({ exclude: { expectedRevision: excluding } });
          if (!result.ok) throw result.error;
        }}
      >
        <p>This part stops landing; what it already landed stays.</p>
      </ConfirmDialog>
    </li>
  );
}
