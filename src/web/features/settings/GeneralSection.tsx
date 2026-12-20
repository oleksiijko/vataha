import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Link } from "react-router";
import { api } from "@/lib/api";
import { SETTINGS_KEY, useAgents, useHealth, useSettings, useStateQuery } from "@/lib/data";
import { describeFailure } from "@/lib/failure";
import { FONT_SIZES, setFontSize, useFontSize } from "@/lib/font-size";
import {
  type NotificationPermissionState,
  setReviewNotifications,
  turnOffNotifications,
  turnOnNotifications,
  useNotifications,
} from "@/lib/notify";
import { THEME_LABELS, type ThemePreference, useTheme } from "@/lib/theme";
import { Button } from "@/ui/button";
import { CopyButton } from "@/ui/copy-button";
import { FailureMessage } from "@/ui/failure";
import { Hint } from "@/ui/help";
import { AgentAvatar } from "@/ui/identity";
import { Truncated } from "@/ui/layout";
import { Segmented } from "@/ui/segmented";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/ui/select";
import { Skeleton } from "@/ui/skeleton";
import { Switch } from "@/ui/switch";
import { ProviderResumeRows } from "./ProviderResumeRows";
import { SectionHeader, SettingGroup, SettingRow } from "./parts";
import { SETTINGS_SECTIONS } from "./sections";

const SECTION = SETTINGS_SECTIONS[0];

export function GeneralSection() {
  return (
    <section aria-labelledby="settings-general">
      <SectionHeader
        id="settings-general"
        title={SECTION.label}
        description={SECTION.description}
      />
      <SettingGroup>
        <ThemeRow />
        <FontSizeRow />
        <NotificationsRow />
        <AutostartRow />
        <DefaultAgentRow />
        <ProviderResumeRows />
        <DataFolderRow />
        <VersionRow />
      </SettingGroup>
    </section>
  );
}

const THEME_OPTIONS = [
  { value: "auto", label: THEME_LABELS.auto },
  { value: "dark", label: THEME_LABELS.dark },
  { value: "light", label: THEME_LABELS.light },
] as const satisfies readonly { value: ThemePreference; label: string }[];

function ThemeRow() {
  const { preference, setPreference } = useTheme();
  return (
    <SettingRow label="Theme" description="Auto follows your system. Saved in this browser.">
      <Segmented
        label="Theme"
        options={THEME_OPTIONS}
        value={preference}
        onValueChange={setPreference}
      />
    </SettingRow>
  );
}

const BLOCKED: Record<Exclude<NotificationPermissionState, "granted" | "default">, string> = {
  denied:
    "Your browser blocks notifications from Vataha. Allow them in the browser's settings for this site, then reload this page.",
  unsupported: "This browser can't show notifications.",
};

function NotificationsRow() {
  const { enabled, reviews, permission } = useNotifications();
  const active = enabled && permission === "granted";
  const [asking, setAsking] = useState(false);
  const [answer, setAnswer] = useState<string | null>(null);

  const change = async (on: boolean) => {
    setAnswer(null);
    if (!on) {
      turnOffNotifications();
      return;
    }
    setAsking(true);
    try {
      const result = await turnOnNotifications();
      if (result === "default") setAnswer("The browser didn't answer. Try again.");
    } catch (error) {
      console.warn("[notify] asking for permission failed", error);
      setAnswer("The browser couldn't ask for permission. Try again.");
    } finally {
      setAsking(false);
    }
  };

  const blocked = permission === "denied" || permission === "unsupported" ? permission : null;
  const problem = blocked ? BLOCKED[blocked] : answer;
  return (
    <>
      <SettingRow
        label={<label htmlFor="settings-notifications">Notifications</label>}
        description="Tell you when a task needs you while Vataha is in the background."
        below={
          problem && (
            <p
              id="settings-notifications-problem"
              role="status"
              className="text-meta text-warning-foreground"
            >
              {problem}
            </p>
          )
        }
      >
        <Switch
          id="settings-notifications"
          checked={active}
          aria-describedby={problem ? "settings-notifications-problem" : undefined}
          disabled={asking || blocked !== null}
          onCheckedChange={(on) => void change(on)}
        />
      </SettingRow>
      {active && (
        <SettingRow
          label={<label htmlFor="settings-review-alerts">Ready for review</label>}
          description="Also notify me when a task moves to Review. Skip individual steps."
        >
          <Switch
            id="settings-review-alerts"
            checked={reviews}
            onCheckedChange={setReviewNotifications}
          />
        </SettingRow>
      )}
    </>
  );
}

const NO_DEFAULT = "none";

function DefaultAgentRow() {
  const client = useQueryClient();
  const settings = useSettings();
  const agents = useAgents();
  const [saved, setSaved] = useState(false);
  const save = useMutation({
    mutationFn: (agentId: string | null) =>
      api.settings.set("defaultAgentId", {
        value: agentId,
        expectedRevision: settings.data?.revision ?? 0,
      }),
    onMutate: () => setSaved(false),
    onError: () => {
      void settings.refetch();
    },
    onSuccess: (next) => {
      client.setQueryData(SETTINGS_KEY, next);
      setSaved(true);
    },
  });

  const description = "A new task gets the agent of your last task. Your first task gets this one.";
  if (settings.isPending || agents.isPending) {
    return (
      <SettingRow label="Default agent" description={description}>
        <Skeleton className="h-8 w-44" />
      </SettingRow>
    );
  }
  if (settings.isError || agents.isError) {
    return (
      <SettingRow
        label="Default agent"
        description={description}
        below={
          <p role="alert" className="text-meta text-danger-foreground">
            Couldn't load this setting: {describeFailure(settings.error ?? agents.error).message}
          </p>
        }
      >
        <Button
          variant="outline"
          onClick={() => void (settings.isError ? settings.refetch() : agents.refetch())}
        >
          Try again
        </Button>
      </SettingRow>
    );
  }

  const list = agents.data;
  const stored = settings.data.defaultAgentId;
  const current = typeof stored === "string" && list.some((a) => a.id === stored) ? stored : null;
  return (
    <SettingRow
      label={<label htmlFor="settings-default-agent">Default agent</label>}
      description={description}
      below={
        save.isError ? (
          <p role="alert" className="text-meta text-danger-foreground">
            Not saved: {describeFailure(save.error).message}
          </p>
        ) : saved ? (
          <p role="status" className="text-meta text-muted-foreground">
            Saved.
          </p>
        ) : null
      }
    >
      {list.length === 0 ? (
        <Link to="/agents" className="text-ui font-medium underline underline-offset-4">
          Create an agent first
        </Link>
      ) : (
        <Select
          value={save.isPending ? (save.variables ?? NO_DEFAULT) : (current ?? NO_DEFAULT)}
          disabled={save.isPending}
          onValueChange={(value) => save.mutate(value === NO_DEFAULT ? null : value)}
        >
          <SelectTrigger id="settings-default-agent" className="w-52">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={NO_DEFAULT}>No default</SelectItem>
            {list.map((agent) => (
              <SelectItem key={agent.id} value={agent.id}>
                <span className="flex items-center gap-2">
                  <AgentAvatar name={agent.name} color={agent.color} size="sm" />
                  {agent.name}
                </span>
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      )}
    </SettingRow>
  );
}

function DataFolderRow() {
  const state = useStateQuery();
  const dataDir = state.data?.dataDir;
  return (
    <SettingRow
      label={
        <>
          Data folder
          <Hint label="About the data folder">
            Vataha keeps tasks, settings and connection secrets in this folder. Another one can be
            named with VATAHA_DATA_DIR when Vataha starts.
          </Hint>
        </>
      }
      description="Where Vataha keeps tasks, settings and secrets."
    >
      {dataDir ? (
        <span className="flex min-w-0 items-center gap-1">
          <code data-testid="data-folder" className="min-w-0 font-mono text-mono">
            <Truncated>{dataDir}</Truncated>
          </code>
          <CopyButton text={dataDir} label="Copy the data folder's path" />
        </span>
      ) : (
        <Skeleton className="h-4 w-40" />
      )}
    </SettingRow>
  );
}

function VersionRow() {
  const health = useHealth();
  return (
    <SettingRow label="Version" description="The Vataha running on this computer.">
      {health.isPending ? (
        <Skeleton className="h-4 w-16" />
      ) : health.isError ? (
        <span role="alert" className="flex items-center gap-2 text-ui text-danger-foreground">
          Couldn't read
          <Button variant="outline" size="sm" onClick={() => void health.refetch()}>
            Try again
          </Button>
        </span>
      ) : (
        <span className="font-mono text-mono">{health.data.version}</span>
      )}
    </SettingRow>
  );
}

function AutostartRow() {
  const client = useQueryClient();
  const key = ["autostart"];
  const status = useQuery({ queryKey: key, queryFn: ({ signal }) => api.autostart.get(signal) });
  const save = useMutation({
    mutationFn: api.autostart.set,
    onSuccess: (next) => client.setQueryData(key, next),
  });
  const error = save.error ?? status.error;
  return (
    <SettingRow
      label={<label htmlFor="settings-autostart">Start at login</label>}
      description="Run in the background when you sign in to this computer."
      below={
        error ? (
          <div role="alert" className="text-meta text-danger-foreground">
            <FailureMessage failure={describeFailure(error)} />
          </div>
        ) : save.data ? (
          <div role="status" className="text-meta text-muted-foreground">
            {save.data.message}
            {save.data.files.map((file) => (
              <div key={file} className="break-all font-mono">
                {file}
              </div>
            ))}
          </div>
        ) : null
      }
    >
      {status.isPending ? (
        <Skeleton className="h-5 w-9" />
      ) : status.isError ? (
        <Button variant="outline" onClick={() => void status.refetch()}>
          Try again
        </Button>
      ) : (
        <Switch
          id="settings-autostart"
          checked={status.data.enabled}
          disabled={save.isPending}
          onCheckedChange={(enabled) => save.mutate(enabled)}
        />
      )}
    </SettingRow>
  );
}

function FontSizeRow() {
  const size = useFontSize();
  return (
    <SettingRow
      label={<label htmlFor="settings-font-size">Font size</label>}
      description="Cmd/Ctrl +, − or 0. Saved in this browser."
    >
      <Select value={String(size)} onValueChange={(value) => setFontSize(Number(value))}>
        <SelectTrigger id="settings-font-size" className="w-28">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {FONT_SIZES.map((value) => (
            <SelectItem key={value} value={String(value)}>
              {value}%
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </SettingRow>
  );
}
