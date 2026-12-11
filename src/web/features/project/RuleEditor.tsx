import {
  type PermissionRule,
  permissionRuleSchema,
  ruleDecisionSchema,
  ruleKindSchema,
} from "@shared/config";
import { RULE_ARGV_MAX } from "@shared/limits";
import { Plus, X } from "lucide-react";
import { useState } from "react";
import { useAgents } from "@/lib/data";
import { type FieldErrors, fieldErrorsFromApi, fieldErrorsFromIssues } from "@/lib/field-errors";
import type { GuardedAction } from "@/lib/guarded-action";
import { Button } from "@/ui/button";
import { ConfirmDialog } from "@/ui/confirm-dialog";
import { FailureMessage } from "@/ui/failure";
import { Field, fieldControlProps } from "@/ui/field";
import { Hint } from "@/ui/help";
import { IconButton } from "@/ui/icon-button";
import { Input } from "@/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/ui/select";
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@/ui/sheet";

const KIND_LABEL = {
  read: "Read files",
  edit: "Edit files",
  execute: "Run commands",
  fetch: "Fetch",
  other: "Other tools",
};
const DECISION_LABEL = { allow: "Allow without asking", deny: "Refuse", ask: "Ask first" };
const FIELDS = ["scope", "match", "decision"] as const;

export function RuleEditor({
  rule,
  onSave,
  onClose,
  actionGuard: guard,
}: {
  rule: PermissionRule | null;
  onSave: (rule: PermissionRule) => Promise<unknown>;
  onClose: () => void;
  actionGuard: GuardedAction;
}) {
  const agents = useAgents().data ?? [];
  const [base] = useState<PermissionRule>(
    rule ?? { scope: {}, match: { kind: "execute", command: [""] }, decision: "deny" },
  );
  const [draft, setDraft] = useState(base);
  const [errors, setErrors] = useState<FieldErrors<(typeof FIELDS)[number]>>({});
  const busy = guard.busy;
  const [discarding, setDiscarding] = useState(false);
  const dirty = JSON.stringify(draft) !== JSON.stringify(base);
  const set = (patch: Partial<PermissionRule>) => {
    setDraft((current) => ({ ...current, ...patch }));
    setErrors({});
  };
  const save = async () => {
    const parsed = permissionRuleSchema.safeParse(draft);
    if (!parsed.success) {
      setErrors(fieldErrorsFromIssues(parsed.error.issues, FIELDS));
      return;
    }
    await guard.run(
      async () => {
        await onSave(parsed.data);
        onClose();
      },
      (error) => {
        setErrors(
          fieldErrorsFromApi(error, FIELDS, (message) =>
            message.startsWith("Rule ") ? "match" : null,
          ),
        );
      },
    );
  };
  return (
    <>
      <Sheet
        open
        onOpenChange={(open) => {
          if (!open && !guard.isRunning()) {
            if (dirty) setDiscarding(true);
            else onClose();
          }
        }}
      >
        <SheetContent aria-describedby={undefined}>
          <SheetHeader>
            <SheetTitle>{rule ? "Edit rule" : "Add rule"}</SheetTitle>
          </SheetHeader>
          <form
            noValidate
            className="flex min-h-0 flex-1 flex-col gap-4"
            onSubmit={(event) => {
              event.preventDefault();
              void save();
            }}
          >
            <fieldset disabled={busy} className="grid min-h-0 gap-4 overflow-y-auto px-0.5 pb-2">
              <Field id="rule-agent" label="Agent" error={errors.scope}>
                <Select
                  value={draft.scope.agent === undefined ? "all" : `agent:${draft.scope.agent}`}
                  onValueChange={(value) =>
                    set({ scope: value === "all" ? {} : { agent: value.slice("agent:".length) } })
                  }
                >
                  <SelectTrigger {...fieldControlProps("rule-agent", errors.scope)}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">Every agent</SelectItem>
                    {draft.scope.agent &&
                      !agents.some((agent) => agent.name === draft.scope.agent) && (
                        <SelectItem value={`agent:${draft.scope.agent}`}>
                          {draft.scope.agent}
                        </SelectItem>
                      )}
                    {agents.map((agent) => (
                      <SelectItem key={agent.id} value={`agent:${agent.name}`}>
                        {agent.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </Field>
              <Field id="rule-kind" label="Action">
                <Select
                  value={draft.match.kind ?? "__all"}
                  onValueChange={(value) => {
                    const parsed = ruleKindSchema.safeParse(value);
                    set({
                      match: { ...draft.match, kind: parsed.success ? parsed.data : undefined },
                    });
                  }}
                >
                  <SelectTrigger id="rule-kind">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="__all">Any action</SelectItem>
                    {ruleKindSchema.options.map((kind) => (
                      <SelectItem key={kind} value={kind}>
                        {KIND_LABEL[kind]}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </Field>
              <Field id="rule-decision" label="Decision" error={errors.decision}>
                <Select
                  value={draft.decision}
                  onValueChange={(value) => {
                    const parsed = ruleDecisionSchema.safeParse(value);
                    if (parsed.success) set({ decision: parsed.data });
                  }}
                >
                  <SelectTrigger {...fieldControlProps("rule-decision", errors.decision)}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {ruleDecisionSchema.options.map((decision) => (
                      <SelectItem key={decision} value={decision}>
                        {DECISION_LABEL[decision]}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </Field>
              <fieldset
                aria-labelledby="rule-command-label"
                aria-describedby={errors.match ? "rule-match-error" : undefined}
                className="grid gap-2"
              >
                <span id="rule-command-label" className="flex items-center gap-2 font-medium">
                  Command
                  <Hint label="About rule commands">
                    Enter the program, then one argument per field. A final * allows any arguments
                    after those words. Allow rules match one plain command exactly.
                  </Hint>
                </span>
                {(draft.match.command ?? []).map((arg, index) => (
                  // biome-ignore lint/suspicious/noArrayIndexKey: arguments are positional, with no row-local state
                  <div key={index} className="flex min-w-0 items-end gap-2">
                    <Field
                      id={`rule-arg-${index}`}
                      label={index === 0 ? "Program" : `Argument ${index}`}
                      className="min-w-0 flex-1"
                    >
                      <Input
                        id={`rule-arg-${index}`}
                        className="font-mono text-mono"
                        value={arg}
                        aria-invalid={Boolean(errors.match)}
                        aria-describedby={errors.match ? "rule-match-error" : undefined}
                        onChange={(event) =>
                          set({
                            match: {
                              ...draft.match,
                              command: draft.match.command?.map((value, position) =>
                                position === index ? event.target.value : value,
                              ),
                            },
                          })
                        }
                      />
                    </Field>
                    <IconButton
                      type="button"
                      label={`Remove argument ${index}`}
                      onClick={() => {
                        const command = draft.match.command?.filter(
                          (_, position) => position !== index,
                        );
                        set({
                          match: { ...draft.match, command: command?.length ? command : undefined },
                        });
                      }}
                    >
                      <X />
                    </IconButton>
                  </div>
                ))}
                <Button
                  type="button"
                  variant="outline"
                  className="justify-self-start"
                  disabled={(draft.match.command?.length ?? 0) >= RULE_ARGV_MAX}
                  onClick={() =>
                    set({
                      match: { ...draft.match, command: [...(draft.match.command ?? []), ""] },
                    })
                  }
                >
                  <Plus />
                  {draft.match.command?.length ? "Add argument" : "Add command"}
                </Button>
              </fieldset>
              <Field id="rule-path" label="File pattern" labelNote="Optional">
                <Input
                  id="rule-path"
                  className="font-mono text-mono"
                  placeholder="src/**"
                  aria-describedby={errors.match ? "rule-match-error" : undefined}
                  value={draft.match.path ?? ""}
                  onChange={(event) =>
                    set({ match: { ...draft.match, path: event.target.value || undefined } })
                  }
                />
              </Field>
              {errors.match && (
                <p id="rule-match-error" role="alert" className="text-meta text-danger-foreground">
                  {errors.match}
                </p>
              )}
            </fieldset>
            {errors.form && (
              <div role="alert" className="text-ui text-danger-foreground">
                <FailureMessage
                  failure={{ message: errors.form, details: errors.details ?? null }}
                />
              </div>
            )}
            <div className="mt-auto flex justify-end gap-2 border-t border-border pt-4">
              <Button type="button" variant="ghost" disabled={busy} onClick={onClose}>
                Cancel
              </Button>
              <Button type="submit" disabled={busy}>
                {busy ? "Saving…" : "Save rule"}
              </Button>
            </div>
          </form>
        </SheetContent>
      </Sheet>
      <ConfirmDialog
        open={discarding}
        onOpenChange={setDiscarding}
        title="Discard changes?"
        confirmLabel="Discard changes"
        onConfirm={async () => onClose()}
      >
        <p>Your unsaved rule will be lost.</p>
      </ConfirmDialog>
    </>
  );
}
