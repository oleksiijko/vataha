import type { Tip } from "@shared/contracts";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { MoreHorizontal } from "lucide-react";
import { useRef, useState } from "react";
import { Link } from "react-router";
import { toast } from "sonner";
import { api } from "@/lib/api";
import { applyLocally, readAgain } from "@/lib/data";
import { describeFailure } from "@/lib/failure";
import { useGuardedAction } from "@/lib/guarded-action";
import { cn } from "@/lib/utils";
import { Button } from "@/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/ui/dropdown-menu";
import { FailureMessage, toastFailure } from "@/ui/failure";
import { IconButton } from "@/ui/icon-button";
import { Truncated } from "@/ui/layout";
import { TIP_DEFINITIONS, tipHref } from "./advisor-model";

export function TipRow({ tip, subject }: { tip: Tip; subject: string }) {
  const client = useQueryClient();
  const guard = useGuardedAction();
  const [counting, setCounting] = useState(false);
  const countingTrigger = useRef<HTMLButtonElement>(null);
  const countingContent = useRef<HTMLDivElement>(null);
  const refresh = () => readAgain(client, { queryKey: ["advisor"] });
  const apply = useMutation({
    mutationFn: () => api.advisor.apply(tip.id),
    onSuccess: (result) => {
      applyLocally({ t: "agent.updated", agent: result.agent });
      const undo = () =>
        guard.run(
          async () => {
            const agent = await api.agents.update(result.agent.id, result.undo.body);
            applyLocally({ t: "agent.updated", agent });
            await refresh();
            toast.success(`${agent.name} is set to Ask first`);
          },
          (error) => {
            toast.error("Could not undo the change", {
              description: <FailureMessage failure={describeFailure(error)} />,
              action: { label: "Retry Undo", onClick: () => void undo() },
            });
          },
        );
      toast.success(`${result.agent.name} is set to Work freely`, {
        action: { label: "Undo", onClick: () => void undo() },
        duration: 10_000,
      });
    },
    onSettled: refresh,
  });
  const dismiss = useMutation({
    mutationFn: () => api.advisor.dismiss(tip.id),
    onSuccess: () => toast.success("Dismissed for a week"),
    onSettled: refresh,
  });
  const busy = guard.busy;
  return (
    <div
      data-testid="advisor-tip"
      className={cn(
        "grid gap-3 border-b border-border py-4 pl-3 last:border-b-0",
        tip.severity === "warning" && "border-l-2 border-l-warning",
      )}
    >
      <div className="flex min-w-0 items-start gap-2">
        <div className="min-w-0 flex-1">
          <p className="text-body [overflow-wrap:anywhere]">{tip.title}</p>
          <Truncated className="mt-1 text-meta text-muted-foreground">{subject}</Truncated>
        </div>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <IconButton
              ref={countingTrigger}
              label={`More for ${subject}`}
              size="icon-sm"
              disabledReason={busy ? "Saving…" : undefined}
            >
              <MoreHorizontal />
            </IconButton>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem
              onSelect={() =>
                void guard.run(
                  () => dismiss.mutateAsync(),
                  (error) => toastFailure("Could not dismiss the tip", error),
                )
              }
            >
              Dismiss for a week
            </DropdownMenuItem>
            <DropdownMenuItem
              onSelect={() => {
                if (!guard.isRunning()) setCounting(true);
              }}
            >
              How this is counted
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      <div>
        {tip.action.type === "open" ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-auto min-h-7 whitespace-normal text-left"
            asChild
          >
            <Link to={tipHref(tip.action.route)}>{tip.action.label}</Link>
          </Button>
        ) : (
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={busy}
            onClick={() =>
              void guard.run(
                () => apply.mutateAsync(),
                (error) => toastFailure("Could not apply the tip", error),
              )
            }
          >
            {apply.isPending ? "Applying…" : "Set to Work freely"}
          </Button>
        )}
      </div>
      <Dialog open={counting} onOpenChange={setCounting}>
        <DialogContent
          ref={countingContent}
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            countingContent.current?.focus();
          }}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            countingTrigger.current?.focus();
          }}
        >
          <DialogHeader>
            <DialogTitle>How this is counted</DialogTitle>
            <DialogDescription>{subject}</DialogDescription>
          </DialogHeader>
          <p className="text-body">{TIP_DEFINITIONS[tip.rule]}</p>
          <p className="text-ui text-muted-foreground">{tip.title}</p>
          {typeof tip.evidence.files === "string" && (
            <pre className="max-h-48 overflow-auto whitespace-pre-wrap break-words font-mono text-mono">
              {tip.evidence.files}
            </pre>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
