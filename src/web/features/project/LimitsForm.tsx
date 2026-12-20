import {
  LIMIT_KEYS,
  LIMIT_LABELS,
  limitsInputSchema,
  type ProjectConfigView,
} from "@shared/config";
import { DEFAULT_LIMITS } from "@shared/limits";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { toast } from "sonner";
import { api } from "@/lib/api";
import { readAgain } from "@/lib/data";
import { type FieldErrors, fieldErrorsFromApi, fieldErrorsFromIssues } from "@/lib/field-errors";
import type { GuardedAction } from "@/lib/guarded-action";
import { Button } from "@/ui/button";
import { FailureMessage } from "@/ui/failure";
import { Field, fieldControlProps } from "@/ui/field";
import { Hint } from "@/ui/help";
import { Input } from "@/ui/input";
import { limitEdits, limitsDraft } from "./limits-model";

export function LimitsForm({
  config,
  actionGuard: guard,
}: {
  config: ProjectConfigView;
  actionGuard: GuardedAction;
}) {
  const client = useQueryClient();
  const [baseConfig, setBaseConfig] = useState(config);
  const [base, setBase] = useState(config.stored.limits ?? {});
  const [draft, setDraft] = useState(() => limitsDraft(base));
  const [errors, setErrors] = useState<FieldErrors<(typeof LIMIT_KEYS)[number]>>({});
  const edits = limitEdits(draft, base);
  const changed = Object.keys(edits).length > 0;
  const changedElsewhere = config.revision !== baseConfig.revision;
  const reload = () => {
    setBaseConfig(config);
    setBase(config.stored.limits ?? {});
    setDraft(limitsDraft(config.stored.limits ?? {}));
    setErrors({});
  };
  const saveError = (error: unknown) =>
    setErrors(
      fieldErrorsFromApi(
        error,
        LIMIT_KEYS,
        (message) => LIMIT_KEYS.find((key) => message.startsWith(`limits.${key}:`)) ?? null,
      ),
    );
  const save = useMutation({
    mutationFn: () => api.config.update(baseConfig, { limits: edits }),
    onSuccess: (next) => {
      setBaseConfig(next);
      setBase(next.stored.limits ?? {});
      setDraft(limitsDraft(next.stored.limits ?? {}));
      toast.success("Limits saved");
    },
    onSettled: () => readAgain(client, { queryKey: ["project-config", config.projectId] }),
  });
  if (changedElsewhere && !changed && !guard.busy) reload();
  return (
    <section aria-labelledby="limits-title" className="grid gap-4">
      <div className="flex items-center gap-2">
        <h2 id="limits-title" className="text-title-sm">
          Limits
        </h2>
        <Hint label="About limits">
          Leave a field empty to use its default. A token budget is checked when a turn ends and
          only when the engine reports usage.
        </Hint>
      </div>
      <form
        noValidate
        className="grid gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          const parsed = limitsInputSchema.safeParse(edits);
          if (!parsed.success) {
            setErrors(fieldErrorsFromIssues(parsed.error.issues, LIMIT_KEYS));
            return;
          }
          setErrors({});
          void guard.run(() => save.mutateAsync(), saveError);
        }}
      >
        <fieldset disabled={guard.busy} className="grid gap-3 sm:grid-cols-2">
          {LIMIT_KEYS.map((key) => {
            const fallback = DEFAULT_LIMITS[key];
            const placeholder =
              fallback === null
                ? "Off"
                : String(key === "checkTimeoutMs" ? fallback / 1000 : fallback);
            const label = `${LIMIT_LABELS[key]}${key === "checkTimeoutMs" ? " (seconds)" : ""}`;
            return (
              <Field key={key} id={`limit-${key}`} label={label} error={errors[key]}>
                <Input
                  {...fieldControlProps(`limit-${key}`, errors[key])}
                  type="number"
                  step="1"
                  placeholder={placeholder}
                  value={draft[key]}
                  onChange={(event) => {
                    setDraft((current) => ({ ...current, [key]: event.target.value }));
                    setErrors((current) => ({ ...current, [key]: undefined }));
                  }}
                />
              </Field>
            );
          })}
        </fieldset>
        {changedElsewhere && changed && (
          <div className="flex flex-wrap items-center gap-2 text-ui">
            <p>Limits changed in another window.</p>
            <Button type="button" variant="outline" size="sm" onClick={reload}>
              Reload
            </Button>
          </div>
        )}
        {errors.form && (
          <div role="alert" className="text-ui text-danger-foreground">
            <FailureMessage failure={{ message: errors.form, details: errors.details ?? null }} />
          </div>
        )}
        <Button
          type="submit"
          variant="outline"
          className="justify-self-start"
          disabled={guard.busy || !changed}
        >
          {guard.busy ? "Saving…" : "Save limits"}
        </Button>
      </form>
    </section>
  );
}
