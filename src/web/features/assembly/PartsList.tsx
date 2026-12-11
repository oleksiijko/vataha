import type { Assembly, AssemblyPart, Task } from "@shared/contracts";
import { useMutation } from "@tanstack/react-query";
import { EllipsisIcon } from "lucide-react";
import { useRef, useState } from "react";
import { Link } from "react-router";
import { Callout } from "@/features/settings/parts";
import { api } from "@/lib/api";
import { applyLocally, useAllTasks } from "@/lib/data";
import { describeFailure } from "@/lib/failure";
import { useKeepFocus } from "@/lib/keep-focus";
import { Button } from "@/ui/button";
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

type PartAction = Parameters<typeof api.assemblies.partAction>[2];

export function PartsList({ assembly, readOnly }: { assembly: Assembly; readOnly: boolean }) {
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
            assemblyId={assembly.taskId}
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
  assemblyId,
  tasks,
  readOnly,
  restoreFocus,
}: {
  part: AssemblyPart;
  assemblyId: string;
  tasks: Task[];
  readOnly: boolean;
  restoreFocus: () => boolean;
}) {
  const task = tasks.find((entry) => entry.id === part.taskId);
  const title = task?.title ?? part.lastLanding?.partTitle ?? "Removed part";
  const name = (id: string) => tasks.find((entry) => entry.id === id)?.title ?? "Removed part";
  const [excluding, setExcluding] = useState(false);
  const mutation = useMutation({
    mutationFn: (action: PartAction | { dependsOn: string[] }) =>
      typeof action === "string"
        ? api.assemblies.partAction(assemblyId, part.taskId, action)
        : api.assemblies.updatePart(assemblyId, part.taskId, action),
    onSuccess: (assembly) => applyLocally({ t: "assembly.updated", assembly }),
  });
  const unavailable = readOnly || part.excluded || task?.archivedAt !== null;
  const busy = mutation.isPending;
  const resolution = part.state === "held" && part.lastLanding?.status === "held_resolution";
  const refused = part.lastLanding?.status === "refused";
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
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <IconButton label={`Actions for ${title}`} size="icon-sm">
                <EllipsisIcon />
              </IconButton>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem
                disabled={busy || part.state === "landing" || part.state === "queued"}
                onSelect={() => mutation.mutate("land")}
              >
                Land now
              </DropdownMenuItem>
              {(refused || (part.state === "held" && !resolution)) && (
                <>
                  <DropdownMenuItem disabled={busy} onSelect={() => mutation.mutate("reland")}>
                    Re-land
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    disabled={busy}
                    onSelect={() => mutation.mutate("adopt-branch")}
                  >
                    Adopt branch
                  </DropdownMenuItem>
                </>
              )}
              <DropdownMenuItem disabled={busy} onSelect={() => setExcluding(true)}>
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
                    mutation.mutate({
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
              onClick={() => mutation.mutate("start-anyway")}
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
          {!unavailable && (
            <Button
              className="mt-2 w-fit"
              variant="outline"
              size="sm"
              disabled={busy}
              onClick={() => mutation.mutate("approve")}
            >
              {busy ? "Approving…" : "Approve resolution"}
            </Button>
          )}
        </Callout>
      )}
      {mutation.error && !excluding && (
        <div role="alert" className="text-ui text-danger-foreground">
          <FailureMessage failure={describeFailure(mutation.error)} />
        </div>
      )}
      <ConfirmDialog
        open={excluding}
        onOpenChange={setExcluding}
        title={`Exclude ${title}?`}
        confirmLabel="Exclude part"
        onFocusLost={restoreFocus}
        onConfirm={async () => {
          await mutation.mutateAsync("exclude");
        }}
      >
        <p>This part stops landing; what it already landed stays.</p>
      </ConfirmDialog>
    </li>
  );
}
