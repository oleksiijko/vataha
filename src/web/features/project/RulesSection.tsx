import type { PermissionRule, RulesView } from "@shared/config";
import { describeRule, rulesCannotStop } from "@shared/config-display";
import { useQueryClient } from "@tanstack/react-query";
import { MoreHorizontal, Plus } from "lucide-react";
import { useRef, useState } from "react";
import { toast } from "sonner";
import { api } from "@/lib/api";
import { readAgain, useAgents, useEngines, useProjectConfig, useProjectRules } from "@/lib/data";
import { describeFailure } from "@/lib/failure";
import { useGuardedAction } from "@/lib/guarded-action";
import { useKeepFocus } from "@/lib/keep-focus";
import { Button } from "@/ui/button";
import { ConfirmDialog } from "@/ui/confirm-dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/ui/dropdown-menu";
import { toastFailure } from "@/ui/failure";
import { Hint } from "@/ui/help";
import { IconButton } from "@/ui/icon-button";
import { InlineCode } from "@/ui/inline-code";
import { ErrorState, ListSkeleton } from "@/ui/states";
import { LimitsForm } from "./LimitsForm";
import { RuleEditor } from "./RuleEditor";

export function RulesSection({ projectId }: { projectId: string }) {
  const config = useProjectConfig(projectId);
  const query = useProjectRules(projectId);
  const engines = useEngines().data ?? [];
  const agentEngineIds = new Set((useAgents().data ?? []).map((agent) => agent.engineId));
  const client = useQueryClient();
  const [editing, setEditing] = useState<{
    index: number;
    rules: PermissionRule[];
    revision: number;
  } | null>(null);
  const [removing, setRemoving] = useState<{
    index: number;
    rules: PermissionRule[];
    revision: number;
  } | null>(null);
  const guard = useGuardedAction();
  const busy = guard.busy;
  const page = useRef<HTMLDivElement>(null);
  const restoreFocus = useKeepFocus(page);
  const refresh = () =>
    Promise.all([
      readAgain(client, { queryKey: ["project-rules", projectId] }),
      readAgain(client, { queryKey: ["project-config", projectId] }),
    ]);
  const saveRules = async (base: Pick<RulesView, "revision">, next: PermissionRule[]) => {
    try {
      await api.config.saveRules(projectId, { rules: next, expectedRevision: base.revision });
      toast.success("Rules saved");
    } finally {
      await refresh();
    }
  };
  const move = async (index: number, offset: number) => {
    if (!query.data) return;
    const base = query.data;
    await guard.run(
      async () => {
        const next = [...base.rules];
        const rule = next.splice(index, 1)[0];
        if (!rule) return;
        next.splice(index + offset, 0, rule);
        await saveRules(base, next);
      },
      (error) => {
        toastFailure("Could not move the rule", error);
      },
    );
  };
  const error = query.error ?? config.error;
  return (
    <div ref={page} className="grid gap-6">
      {query.isPending || config.isPending ? (
        <ListSkeleton rows={8} />
      ) : error ? (
        <ErrorState
          title="Could not load rules and limits"
          description={describeFailure(error).message}
          action={
            <Button variant="outline" onClick={() => void refresh()}>
              Try again
            </Button>
          }
        />
      ) : (
        query.data &&
        config.data && (
          <>
            <section aria-labelledby="rules-title" className="grid gap-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2">
                  <h2 id="rules-title" className="text-title-sm">
                    Rules
                  </h2>
                  <Hint label="About permission rules">
                    The first matching rule wins. Deny rules catch plain spellings, not every way to
                    run a command. Engines working freely may not ask at all.
                  </Hint>
                </div>
                <Button
                  disabled={busy}
                  onClick={() => {
                    if (!guard.isRunning())
                      setEditing({
                        index: -1,
                        rules: query.data.rules,
                        revision: query.data.revision,
                      });
                  }}
                >
                  <Plus />
                  Add rule
                </Button>
              </div>
              <p className="text-meta text-muted-foreground">
                {query.data.source === "file"
                  ? "Saved in the approved project file"
                  : "Saved on this computer"}
              </p>
              {engines
                .filter((engine) => agentEngineIds.has(engine.id) && !engine.followsRules)
                .map((engine) => (
                  <p key={engine.id} className="text-ui text-muted-foreground">
                    {rulesCannotStop(engine.label)}
                  </p>
                ))}
              {query.data.rules.length === 0 ? (
                <p className="py-4 text-ui text-muted-foreground">
                  No project rules. Each agent's autonomy decides.
                </p>
              ) : (
                <ol className="divide-y divide-border border-y border-border">
                  {query.data.rules.map((rule, index) => (
                    <li
                      // biome-ignore lint/suspicious/noArrayIndexKey: rules have no id; the core addresses them by position
                      key={index}
                      data-focus-row={`rule-${index}`}
                      className="flex items-start gap-2 py-3"
                    >
                      <span className="mt-1 text-meta text-muted-foreground">{index + 1}</span>
                      <p className="min-w-0 flex-1 text-ui leading-6 [overflow-wrap:anywhere]">
                        <InlineCode text={describeRule(rule)} />
                      </p>
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <IconButton
                            size="icon-sm"
                            label={`More for rule ${index + 1}`}
                            disabledReason={busy ? "Saving…" : undefined}
                          >
                            <MoreHorizontal />
                          </IconButton>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end">
                          <DropdownMenuItem
                            onSelect={() => {
                              if (!guard.isRunning())
                                setEditing({
                                  index,
                                  rules: query.data.rules,
                                  revision: query.data.revision,
                                });
                            }}
                          >
                            Edit rule
                          </DropdownMenuItem>
                          {index > 0 && (
                            <DropdownMenuItem onSelect={() => void move(index, -1)}>
                              Move up
                            </DropdownMenuItem>
                          )}
                          {index < query.data.rules.length - 1 && (
                            <DropdownMenuItem onSelect={() => void move(index, 1)}>
                              Move down
                            </DropdownMenuItem>
                          )}
                          <DropdownMenuItem
                            variant="destructive"
                            onSelect={() => {
                              if (!guard.isRunning())
                                setRemoving({
                                  index,
                                  rules: query.data.rules,
                                  revision: query.data.revision,
                                });
                            }}
                          >
                            Delete rule
                          </DropdownMenuItem>
                        </DropdownMenuContent>
                      </DropdownMenu>
                    </li>
                  ))}
                </ol>
              )}
            </section>
            <LimitsForm config={config.data} actionGuard={guard} />
          </>
        )
      )}
      {editing && (
        <RuleEditor
          actionGuard={guard}
          rule={editing.rules[editing.index] ?? null}
          onClose={() => setEditing(null)}
          onSave={(rule) => {
            const next = [...editing.rules];
            if (editing.index < 0) next.push(rule);
            else next[editing.index] = rule;
            return saveRules(editing, next);
          }}
        />
      )}
      <ConfirmDialog
        open={removing !== null}
        onOpenChange={(open) => {
          if (!open) setRemoving(null);
        }}
        actionGuard={guard}
        title="Delete this rule?"
        confirmLabel="Delete rule"
        onFocusLost={restoreFocus}
        onConfirm={async () => {
          if (removing === null) return;
          await saveRules(
            removing,
            removing.rules.filter((_, index) => index !== removing.index),
          );
        }}
      >
        <p>The next matching rule, or the agent's autonomy, will decide instead.</p>
      </ConfirmDialog>
    </div>
  );
}
