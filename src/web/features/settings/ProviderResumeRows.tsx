import {
  DEFAULT_PROVIDER_RESUME,
  type ProviderResumeSettings,
  providerResumeSettingsSchema,
} from "@shared/provider-limit";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { api } from "@/lib/api";
import { reloadAfterConflict, SETTINGS_KEY, useSettings } from "@/lib/data";
import { describeFailure } from "@/lib/failure";
import { Button } from "@/ui/button";
import { FailureMessage } from "@/ui/failure";
import { Input } from "@/ui/input";
import { Skeleton } from "@/ui/skeleton";
import { Switch } from "@/ui/switch";
import { SettingRow } from "./parts";

export function ProviderResumeRows() {
  const settings = useSettings();
  const client = useQueryClient();
  const [delay, setDelay] = useState<string | null>(null);
  const save = useMutation({
    mutationFn: (value: ProviderResumeSettings) =>
      api.settings.set("providerResume", { value, expectedRevision: settings.data?.revision ?? 0 }),
    onSuccess: (next) => {
      client.setQueryData(SETTINGS_KEY, next);
      setDelay(null);
    },
    onError: (error) => reloadAfterConflict(error, client, { queryKey: SETTINGS_KEY }),
  });
  const parsed = providerResumeSettingsSchema.safeParse(
    settings.data?.providerResume ?? DEFAULT_PROVIDER_RESUME,
  );
  const error = save.error ?? settings.error ?? (parsed.success ? null : parsed.error);
  if (settings.isPending)
    return (
      <SettingRow label="Auto-resume">
        <Skeleton className="h-5 w-9" />
      </SettingRow>
    );
  if (settings.isError || !parsed.success)
    return (
      <SettingRow label="Auto-resume" below={<FailureMessage failure={describeFailure(error)} />}>
        <Button variant="outline" onClick={() => void settings.refetch()}>
          Try again
        </Button>
      </SettingRow>
    );
  const current = parsed.data;
  const seconds = Number(delay ?? current.delaySeconds);
  const valid = Number.isInteger(seconds) && seconds >= 10 && seconds <= 3600;
  return (
    <>
      <SettingRow
        label={<label htmlFor="provider-resume">Auto-resume after usage limits</label>}
        description="Retry up to three times after a provider rate or usage limit."
        below={
          error ? (
            <div role="alert" className="text-meta text-danger-foreground">
              <FailureMessage failure={describeFailure(error)} />
            </div>
          ) : undefined
        }
      >
        <Switch
          id="provider-resume"
          checked={current.enabled}
          disabled={save.isPending}
          onCheckedChange={(enabled) => save.mutate({ ...current, enabled })}
        />
      </SettingRow>
      <SettingRow
        label={<label htmlFor="provider-resume-delay">Retry delay (seconds)</label>}
        description="Used only when the engine gives no reset time. 10–3600 seconds."
      >
        <div className="flex gap-2">
          <Input
            id="provider-resume-delay"
            type="number"
            min={10}
            max={3600}
            className="w-24"
            value={delay ?? current.delaySeconds}
            onChange={(event) => setDelay(event.target.value)}
            aria-invalid={!valid}
          />
          <Button
            variant="outline"
            disabled={!valid || delay === null || save.isPending}
            onClick={() => save.mutate({ ...current, delaySeconds: seconds })}
          >
            Save
          </Button>
        </div>
      </SettingRow>
    </>
  );
}
