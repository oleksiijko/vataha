import { useState } from "react";
import { ApiError, api } from "@/lib/api";
import { useEngines } from "@/lib/data";
import { describeFailure } from "@/lib/failure";
import { sortErrors } from "@/lib/form-errors";
import { useGuardedAction } from "@/lib/guarded-action";
import { Button } from "@/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/ui/dialog";
import { Field, fieldControlProps } from "@/ui/field";
import { Input } from "@/ui/input";
import { Textarea } from "@/ui/textarea";
import {
  type EngineErrors,
  type EngineForm,
  engineClashError,
  engineFieldOf,
  toCustomEngine,
  validateEngineForm,
} from "./engine-form";

const EMPTY: EngineForm = { name: "", command: "", args: "" };

type AddEngineDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
};

/** Adds an engine Vataha doesn't know: any program that speaks the Agent Client Protocol. */
/** The new engine reaches the list through its live update, not this request's answer. */
export function AddEngineDialog({ open, onOpenChange }: AddEngineDialogProps) {
  const [form, setForm] = useState<EngineForm>(EMPTY);
  const [errors, setErrors] = useState<EngineErrors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const action = useGuardedAction();
  const busy = action.busy;
  const engines = useEngines();

  const set = (field: keyof EngineForm, value: string) => {
    setForm((current) => ({ ...current, [field]: value }));
    setErrors((current) => ({ ...current, [field]: undefined }));
  };

  const close = (next: boolean) => {
    if (action.isRunning()) return;
    if (!next) {
      setForm(EMPTY);
      setErrors({});
      setFormError(null);
    }
    onOpenChange(next);
  };

  const submit = async () => {
    const found = validateEngineForm(form);
    setErrors(found);
    setFormError(null);
    if (Object.values(found).some(Boolean)) return;
    const input = toCustomEngine(form);
    await action.run(
      async () => {
        await api.engines.addCustom(input);
        setForm(EMPTY);
        setErrors({});
        onOpenChange(false);
      },
      (error) => {
        if (
          error instanceof ApiError &&
          error.status === 409 &&
          error.message.includes("already exists")
        ) {
          setErrors({ name: engineClashError(input.id, engines.data ?? []) });
          return;
        }
        const sorted = sortErrors(describeFailure(error).message, engineFieldOf);
        setErrors(sorted.fields);
        setFormError(sorted.form);
      },
    );
  };

  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>Add engine</DialogTitle>
          <DialogDescription>
            For a coding agent Vataha doesn't list. It must speak the Agent Client Protocol.
          </DialogDescription>
        </DialogHeader>
        <form
          noValidate
          className="grid gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          <fieldset disabled={busy} className="grid gap-4">
            <Field id="engine-name" label="Name" error={errors.name}>
              <Input
                {...fieldControlProps("engine-name", errors.name)}
                value={form.name}
                onChange={(event) => set("name", event.target.value)}
                autoComplete="off"
                autoFocus
              />
            </Field>
            <Field
              id="engine-command"
              label="Command"
              hint="The program to start, as you'd type it in a terminal."
              error={errors.command}
            >
              <Input
                {...fieldControlProps("engine-command", errors.command, true)}
                value={form.command}
                onChange={(event) => set("command", event.target.value)}
                className="font-mono text-mono"
                autoComplete="off"
                spellCheck={false}
              />
            </Field>
            <Field
              id="engine-args"
              label="Arguments"
              labelNote="Optional"
              hint="One per line."
              error={errors.args}
            >
              <Textarea
                {...fieldControlProps("engine-args", errors.args, true)}
                value={form.args}
                onChange={(event) => set("args", event.target.value)}
                className="font-mono text-mono"
                spellCheck={false}
              />
            </Field>
          </fieldset>
          {formError && (
            <p role="alert" className="text-ui text-danger-foreground">
              Not added: {formError}
            </p>
          )}
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              size="lg"
              disabled={busy}
              onClick={() => close(false)}
            >
              Cancel
            </Button>
            <Button type="submit" size="lg" disabled={busy}>
              {busy ? "Adding…" : "Add engine"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
