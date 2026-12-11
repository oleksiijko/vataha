import type { Engine, EngineDriver } from "@shared/contracts";
import { useMutation } from "@tanstack/react-query";
import { MoreHorizontalIcon, PlusIcon, RefreshCwIcon } from "lucide-react";
import { useRef, useState } from "react";
import { api } from "@/lib/api";
import { applyLocally, useEngines } from "@/lib/data";
import { describeFailure } from "@/lib/failure";
import { useKeepFocus } from "@/lib/keep-focus";
import { cn } from "@/lib/utils";
import { Badge } from "@/ui/badge";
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
import { EngineGlyph } from "@/ui/identity";
import { Segmented } from "@/ui/segmented";
import { ErrorState, ListSkeleton } from "@/ui/states";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/ui/tooltip";
import { AddEngineDialog } from "./AddEngineDialog";
import { argsWarning } from "./engine-form";
import {
  connectionReach,
  DRIVER_LABEL,
  driverChoices,
  engineHealth,
  NO_MCP_SENTENCE,
  WORK_FREELY_SENTENCE,
} from "./engine-status";
import { Callout, CommandText, SectionHeader } from "./parts";
import { SETTINGS_SECTIONS } from "./sections";

const SECTION = SETTINGS_SECTIONS[1];

/** Writes the engines a check answered into the state, as their live frames would. */
const store = (engines: Engine[]) => {
  for (const engine of engines) applyLocally({ t: "engine.updated", engine });
};

export function EnginesSection() {
  // A removed engine's card takes its dialog with it; focus moves to the card in its place.
  const section = useRef<HTMLElement>(null);
  useKeepFocus(section);
  const engines = useEngines();
  const [adding, setAdding] = useState(false);

  return (
    <section ref={section} aria-labelledby="settings-engines">
      <SectionHeader
        id="settings-engines"
        title={SECTION.label}
        description={SECTION.description}
        help={
          <Hint label="About engines">
            An engine is a coding-agent program such as Claude Code or Codex. Each agent runs on one
            engine; Vataha finds the ones installed on this computer.
          </Hint>
        }
        action={
          <Button variant="outline" onClick={() => setAdding(true)}>
            <PlusIcon />
            Add engine
          </Button>
        }
      />
      {engines.isPending ? (
        <ListSkeleton rows={4} />
      ) : engines.isError ? (
        <ErrorState
          title="Couldn't load engines"
          details={engines.error.message}
          action={
            <Button variant="outline" onClick={() => void engines.refetch()}>
              Try again
            </Button>
          }
        />
      ) : (
        <ul className="grid gap-3">
          {engines.data.map((engine) => (
            <li key={engine.id} data-focus-row={engine.id}>
              <EngineCard engine={engine} />
            </li>
          ))}
        </ul>
      )}
      <AddEngineDialog open={adding} onOpenChange={setAdding} />
    </section>
  );
}

function EngineCard({ engine }: { engine: Engine }) {
  const health = engineHealth(engine);
  const status = engine.status;
  const titleId = `engine-${engine.id}`;
  const argsProblem = argsWarning(engine);
  const refresh = useMutation({
    mutationFn: () => api.engines.refresh(engine.id),
    onSuccess: store,
    onError: (error) => toastFailure(`Couldn't check ${engine.label}`, error),
  });

  return (
    <article
      aria-labelledby={titleId}
      data-testid="engine-card"
      className="grid gap-3 rounded-lg border border-border bg-surface p-4"
    >
      <div className="flex flex-wrap items-center gap-2">
        <EngineGlyph engineId={engine.id} />
        <h3 id={titleId} className="min-w-0 break-words font-medium text-ui">
          {engine.label}
        </h3>
        {engine.experimental && (
          <Tooltip>
            <TooltipTrigger asChild>
              <Badge variant="outline" tabIndex={0} className="cursor-help">
                Experimental
              </Badge>
            </TooltipTrigger>
            <TooltipContent className="max-w-60">
              How Vataha starts this engine hasn't been tested on a real install yet, so it may not
              work.
            </TooltipContent>
          </Tooltip>
        )}
        {!engine.builtin && <Badge variant="outline">Added by you</Badge>}
        <Badge variant={health.badge} data-testid="engine-health">
          {health.label}
        </Badge>
        <div className="ml-auto flex items-center gap-1">
          <IconButton
            label={`Check ${engine.label} again`}
            size="icon-sm"
            {...(refresh.isPending ? { disabledReason: "Checking…" } : {})}
            onClick={() => refresh.mutate()}
          >
            <RefreshCwIcon className={cn(refresh.isPending && "motion-safe:animate-spin")} />
          </IconButton>
          {!engine.builtin && <CustomEngineMenu engine={engine} />}
        </div>
      </div>

      {status && !status.installed ? (
        <Callout tone="neutral">
          {status.problem && (
            <CommandText text={`${status.problem}.`} className="text-muted-foreground" />
          )}
          <EngineFix engine={engine} />
        </Callout>
      ) : (
        <dl className="grid grid-cols-[7rem_minmax(0,1fr)] gap-x-3 gap-y-1.5 text-ui">
          <dt className="text-muted-foreground">Version</dt>
          <dd className="font-mono text-mono">{status ? (status.version ?? "Unknown") : "…"}</dd>
          <dt className="text-muted-foreground">Sign-in</dt>
          <dd>{signInText(engine)}</dd>
          <dt className="text-muted-foreground">Models</dt>
          <dd>
            <ModelList engine={engine} />
          </dd>
        </dl>
      )}

      {/* A notice (API-key billing, the adapter's own Claude Code) replaces the usual billing line. */}
      {engine.id === "claude-code" && !status?.notice && <ClaudeBilling />}
      {status?.notice && (
        <Callout tone="warning" data-testid="engine-notice">
          <CommandText text={status.notice} />
        </Callout>
      )}
      {argsProblem && (
        <Callout tone="warning" data-testid="engine-args-warning">
          <p>
            {argsProblem} Its arguments were saved before Vataha checked them; remove the engine and
            add it again without that character.
          </p>
        </Callout>
      )}
      {status?.installed && status.problem && (
        <Callout tone="warning">
          <CommandText
            text={`Vataha found ${engine.label} but it didn't answer: ${status.problem}.`}
          />
          <EngineFix engine={engine} />
        </Callout>
      )}

      {engine.drivers.length > 1 ? (
        <DriverChoice engine={engine} />
      ) : (
        <ConnectionNote engine={engine} />
      )}
    </article>
  );
}

/**
 * How to fix an engine that is missing or doesn't answer: the core's install hint for a
 * built-in engine; for one you added, its command, which is what to check.
 */
function EngineFix({ engine }: { engine: Engine }) {
  if (engine.builtin) return <CommandText text={engine.installHint} />;
  const command = [engine.launch.command, ...engine.launch.args].join(" ");
  return (
    <>
      <p>Check the command below.</p>
      <p>
        <code className="break-all rounded-sm border border-border bg-surface-2 px-1.5 py-0.5 font-mono text-mono text-foreground">
          {command}
        </code>
      </p>
    </>
  );
}

const CLAUDE_BILLING_URL =
  "https://support.claude.com/en/articles/15036540-use-the-claude-agent-sdk-with-your-claude-plan";

/** How Claude Code's use is billed: information, not a warning. */
function ClaudeBilling() {
  return (
    <p className="text-meta text-muted-foreground" data-testid="claude-billing">
      Runs through the Claude Agent SDK. Today this counts against your Claude plan's usage limits.{" "}
      <a
        href={CLAUDE_BILLING_URL}
        target="_blank"
        rel="noopener noreferrer"
        className="font-medium text-foreground underline underline-offset-4"
      >
        Learn more
        <span className="sr-only"> about how Claude Code is billed (opens in a new tab)</span>
      </a>
    </p>
  );
}

/** For a one-driver engine, what its flags mean for connections; nothing when all agents get them. */
function ConnectionNote({ engine }: { engine: Engine }) {
  const reach = connectionReach(engine);
  if (reach === "always") return null;
  return (
    <p className="text-meta text-muted-foreground">
      {reach === "never" ? NO_MCP_SENTENCE : WORK_FREELY_SENTENCE}
    </p>
  );
}

function signInText(engine: Engine): string {
  const status = engine.status;
  if (!status) return "Checking…";
  if (status.loggedIn === true) return "Signed in";
  if (status.loggedIn === false) return "Not signed in";
  return "Not checked — this engine doesn't say";
}

function ModelList({ engine }: { engine: Engine }) {
  if (engine.models.length === 0) {
    return (
      <span className="text-muted-foreground">
        {engine.driver === "acp" ? "Listed after its first task" : "None reported"}
      </span>
    );
  }
  return (
    <ul className="flex flex-wrap gap-1" aria-label={`${engine.label} models`}>
      {engine.models.map((model) => (
        <li key={model.id}>
          <Badge variant="default" title={model.description ?? undefined}>
            {model.name}
          </Badge>
        </li>
      ))}
    </ul>
  );
}

function DriverChoice({ engine }: { engine: Engine }) {
  const [changedFrom, setChangedFrom] = useState<EngineDriver | null>(null);
  const change = useMutation({
    mutationFn: (driver: EngineDriver) => api.engines.setDriver(engine.id, { driver }),
    // The driver in use when the user picked, before the live frame of the change arrives.
    onMutate: () => {
      setChangedFrom(null);
      return { from: engine.driver };
    },
    // The answer is not stored: it can be older than the live update with the new check.
    onSuccess: (_updated, _driver, context) => setChangedFrom(context.from),
  });
  const choices = driverChoices(engine);
  const [first, second] = choices;
  if (!first || !second) return null;
  const value = change.isPending ? change.variables : engine.driver;
  const labelId = `driver-${engine.id}`;
  const noteId = `driver-note-${engine.id}`;

  return (
    <div className="grid gap-2 border-t border-border pt-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          <span id={labelId} className="font-medium text-ui">
            Driver
          </span>
          <Hint label="About drivers">
            A driver is how Vataha talks to {engine.label}. Both run the same program with your
            account; they differ in what the agent can do while it works.
          </Hint>
        </div>
        <Segmented
          label={`${engine.label} driver`}
          options={[
            { value: first.driver, label: first.label },
            { value: second.driver, label: second.label },
          ]}
          value={value}
          disabled={change.isPending}
          aria-describedby={noteId}
          onValueChange={(driver) => {
            if (driver !== engine.driver && !change.isPending) change.mutate(driver);
          }}
        />
      </div>
      <p id={noteId} className="text-meta text-muted-foreground">
        {change.isPending
          ? "Saving the driver…"
          : "A change applies to tasks and chats started after it; sessions already started keep the driver they began with."}
      </p>
      <ul className="grid gap-1 text-meta text-muted-foreground">
        {choices.map((choice) => (
          <li key={choice.driver}>
            <span className="font-medium text-foreground">{choice.label}:</span> {choice.sentence}
          </li>
        ))}
      </ul>
      <div aria-live="polite" className="text-meta">
        {change.isError ? (
          <p role="alert" className="text-danger-foreground">
            Not changed: {describeFailure(change.error).message}
          </p>
        ) : changedFrom && changedFrom !== engine.driver ? (
          <p className="text-muted-foreground">
            Saved. Sessions already started keep the {DRIVER_LABEL[changedFrom]} driver; tasks and
            chats started from now on use {DRIVER_LABEL[engine.driver]}.
          </p>
        ) : null}
      </div>
    </div>
  );
}

function CustomEngineMenu({ engine }: { engine: Engine }) {
  const [confirming, setConfirming] = useState(false);
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <IconButton label={`More for ${engine.label}`} size="icon-sm">
            <MoreHorizontalIcon />
          </IconButton>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem variant="destructive" onSelect={() => setConfirming(true)}>
            Remove engine…
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <ConfirmDialog
        open={confirming}
        onOpenChange={setConfirming}
        title={`Remove ${engine.label}?`}
        confirmLabel="Remove engine"
        onConfirm={async () => {
          await api.engines.removeCustom(engine.id);
          applyLocally({ t: "engine.removed", engineId: engine.id });
        }}
      >
        <p>
          Vataha forgets how to start it; the program stays installed on this computer. Agents that
          use it fail to start until you give them another engine.
        </p>
      </ConfirmDialog>
    </>
  );
}
