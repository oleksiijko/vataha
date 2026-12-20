import type { Engine, EngineDriver } from "@shared/contracts";
import { REVISION_CONFLICT } from "@shared/revision";
import { MoreHorizontalIcon, PlusIcon, RefreshCwIcon } from "lucide-react";
import { useRef, useState } from "react";
import { ApiError, api } from "@/lib/api";
import { applyLocally, useEngines } from "@/lib/data";
import { describeFailure, type Failure } from "@/lib/failure";
import { type GuardedAction, useGuardedAction } from "@/lib/guarded-action";
import { useKeepFocus } from "@/lib/keep-focus";
import { Badge } from "@/ui/badge";
import { Button } from "@/ui/button";
import { ConfirmDialog } from "@/ui/confirm-dialog";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/ui/dropdown-menu";
import { FailureMessage, toastFailure } from "@/ui/failure";
import { CommandField } from "@/ui/field";
import { Hint } from "@/ui/help";
import { IconButton } from "@/ui/icon-button";
import { EngineGlyph } from "@/ui/identity";
import { codeSpans, InlineCode } from "@/ui/inline-code";
import { Segmented } from "@/ui/segmented";
import { EmptyState, ErrorState, ListSkeleton } from "@/ui/states";
import { Switch } from "@/ui/switch";
import { AccountDialog } from "./AccountDialog";
import { AdapterDownload } from "./AdapterDownload";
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
import { ModelDiscovery } from "./ModelDiscovery";
import { Callout, SectionHeader } from "./parts";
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
  const [addingAccount, setAddingAccount] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const current = engines.data?.find((engine) => engine.id === selected);
  const edited = engines.data?.find((engine) => engine.id === editing);

  return (
    <section ref={section} aria-labelledby="settings-engines">
      <SectionHeader
        id="settings-engines"
        title={SECTION.label}
        help={
          <Hint label="About engines">
            An engine is a coding-agent program such as Claude Code or Codex. Each agent runs on one
            engine; Vataha finds the ones installed on this computer.
          </Hint>
        }
        action={
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="outline">
                <PlusIcon /> Add engine
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem onSelect={() => setAddingAccount(true)}>
                Another account…
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => setAdding(true)}>Custom engine…</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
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
      ) : engines.data.length === 0 ? (
        <EmptyState headline="No engines yet" description="Add an engine to start your crew." />
      ) : (
        <ul className="grid gap-2">
          {engines.data.map((engine) => (
            <li key={engine.id} data-focus-row={engine.id}>
              <EngineCard engine={engine} onManage={() => setSelected(engine.id)} />
            </li>
          ))}
        </ul>
      )}
      <AddEngineDialog open={adding} onOpenChange={setAdding} />
      {current && (
        <EngineDetails
          engine={current}
          onClose={() => setSelected(null)}
          onEdit={() => {
            setEditing(current.id);
            setSelected(null);
          }}
        />
      )}
      {(addingAccount || edited) && (
        <AccountDialog
          engines={engines.data ?? []}
          {...(edited ? { engine: edited } : {})}
          onClose={() => {
            setAddingAccount(false);
            setEditing(null);
          }}
          onSaved={(saved) => {
            setAddingAccount(false);
            setEditing(null);
            setSelected(saved.id);
          }}
        />
      )}
    </section>
  );
}

function EngineCard({ engine, onManage }: { engine: Engine; onManage: () => void }) {
  const health = engineHealth(engine);
  return (
    <article
      aria-labelledby={`engine-${engine.id}`}
      data-testid="engine-card"
      className="flex items-center gap-3 rounded-lg border border-border bg-surface p-4"
    >
      <EngineGlyph engineId={engine.account?.engineId ?? engine.id} />
      <div className="min-w-0 flex-1">
        <h3 id={`engine-${engine.id}`} className="break-words font-medium text-ui">
          {engine.label}
        </h3>
        <div className="mt-1 flex flex-wrap items-center gap-2">
          <Badge variant={health.badge} data-testid="engine-health">
            {health.label}
          </Badge>
          <span className="text-meta text-muted-foreground">
            {engine.account
              ? "Separate account"
              : engine.builtin
                ? "Default account"
                : "Custom engine"}
          </span>
          {engine.experimental && <Badge variant="outline">Experimental</Badge>}
        </div>
      </div>
      <Button variant="outline" onClick={onManage}>
        {engine.status?.installed && engine.status.loggedIn !== false && !engine.status.problem
          ? "Manage"
          : "Set up"}
      </Button>
    </article>
  );
}

function EngineDetails({
  engine,
  onClose,
  onEdit,
}: {
  engine: Engine;
  onClose: () => void;
  onEdit: () => void;
}) {
  const action = useGuardedAction();
  const status = engine.status;
  const argsProblem = argsWarning(engine);
  const health = engineHealth(engine);
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !action.isRunning()) onClose();
      }}
    >
      <DialogContent className="max-h-[calc(100dvh-2rem)] max-w-xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{engine.label}</DialogTitle>
          <DialogDescription>
            {engine.account
              ? "Separate account"
              : engine.builtin
                ? "Default account"
                : "Custom engine"}
          </DialogDescription>
        </DialogHeader>
        <div className="flex items-center justify-between gap-3">
          <Badge variant={health.badge} data-testid="engine-health">
            {health.label}
          </Badge>
          <Button
            variant="outline"
            size="sm"
            disabled={action.busy}
            onClick={() =>
              void action.run(
                async () => store(await api.engines.refresh(engine.id)),
                (error) => toastFailure(`Couldn't check ${engine.label}`, error),
              )
            }
          >
            <RefreshCwIcon /> Check again
          </Button>
        </div>
        <div className="flex items-center justify-between gap-3">
          <label htmlFor={`enabled-${engine.id}`} className="text-ui">
            Enabled for new turns
          </label>
          <Switch
            id={`enabled-${engine.id}`}
            checked={engine.enabled !== false}
            disabled={action.busy}
            onCheckedChange={(enabled) =>
              void action.run(
                async () => {
                  store([await api.engines.setEnabled(engine.id, enabled, engine.revision)]);
                },
                async (error) => {
                  toastFailure("Couldn't change engine availability", error);
                  if (error instanceof ApiError && error.status === 409) {
                    try {
                      store(await api.engines.list());
                    } catch (reloadError) {
                      toastFailure("Couldn't reload engines", reloadError);
                    }
                  }
                },
              )
            }
          />
        </div>
        <QuotaDetails engine={engine} />
        {engine.adapter && engine.adapter.state !== "ready" ? (
          <AdapterDownload engine={engine} />
        ) : status && !status.installed ? (
          <Callout tone="neutral">
            {status.problem && (
              <p className="min-w-0 break-words text-ui leading-6 text-muted-foreground">
                <InlineCode text={`${status.problem}.`} copy />
              </p>
            )}
            <EngineFix engine={engine} />
          </Callout>
        ) : (
          <dl className="grid grid-cols-[7rem_minmax(0,1fr)] gap-x-3 gap-y-1.5 text-ui">
            <dt className="text-muted-foreground">Version</dt>
            <dd className="break-all font-mono text-mono">
              {status ? (status.version ?? "Unknown") : "…"}
            </dd>
            <dt className="text-muted-foreground">Sign-in</dt>
            <dd>{signInText(engine)}</dd>
            <dt className="text-muted-foreground">Models</dt>
            <dd>
              <ModelList engine={engine} />
            </dd>
          </dl>
        )}

        {/* A notice (API-key billing, the adapter's own Claude Code) replaces the usual billing line. */}
        {(engine.account?.engineId ?? engine.id) === "claude-code" && !status?.notice && (
          <ClaudeBilling />
        )}
        {status?.notice && (
          <Callout tone="warning" data-testid="engine-notice">
            <p className="text-ui leading-6">
              <InlineCode text={status.notice} />
            </p>
          </Callout>
        )}
        {argsProblem && (
          <Callout tone="warning" data-testid="engine-args-warning">
            <p>
              {argsProblem} Its arguments were saved before Vataha checked them; remove the engine
              and add it again without that character.
            </p>
          </Callout>
        )}
        {status?.installed && status.problem && (
          <Callout tone="warning">
            <p className="min-w-0 break-words text-ui leading-6">
              <InlineCode
                text={`Vataha found ${engine.label} but it didn't answer: ${status.problem}.`}
                copy
              />
            </p>
            <EngineFix engine={engine} />
          </Callout>
        )}

        {engine.drivers.length > 1 ? (
          <DriverChoice engine={engine} action={action} />
        ) : (
          <ConnectionNote engine={engine} />
        )}

        {engine.account && (
          <div className="grid gap-3 border-t border-border pt-3">
            <CommandField
              id={`folder-${engine.id}`}
              label="Configuration folder"
              value={engine.account.directory}
              readOnly
            />
            {engine.setup?.loginCommand && (
              <CommandField
                id={`login-${engine.id}`}
                label="Sign-in command"
                value={engine.setup.loginCommand}
                readOnly
                hint={
                  engine.setup.shell === "powershell"
                    ? "Run in PowerShell, then check again."
                    : "Run in your terminal, then check again."
                }
              />
            )}
            <Button variant="outline" onClick={onEdit} disabled={action.busy}>
              Edit account
            </Button>
          </div>
        )}
        {!engine.account && engine.setup?.loginCommand && (
          <details className="text-ui">
            <summary className="w-fit cursor-pointer text-muted-foreground">
              Sign-in instructions
            </summary>
            <div className="mt-3">
              <CommandField
                id={`login-${engine.id}`}
                label="Sign-in command"
                value={engine.setup.loginCommand}
                readOnly
                hint="Run in your terminal, then check again."
              />
            </div>
          </details>
        )}
        {!engine.builtin && !engine.account && <CustomEngineMenu engine={engine} action={action} />}
        <DialogFooter>
          <Button variant="outline" disabled={action.busy} onClick={onClose}>
            Done
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * How to fix an engine that is missing or doesn't answer: the core's install hint for a
 * built-in engine; for one you added, its command, which is what to check.
 */
function EngineFix({ engine }: { engine: Engine }) {
  const install = codeSpans(engine.installHint)[1];
  return (
    <details className="text-ui">
      <summary className="w-fit cursor-pointer">Install instructions</summary>
      <div className="mt-3 grid gap-3">
        {install ? (
          <CommandField
            id={`install-${engine.id}`}
            label="Install command"
            value={install}
            readOnly
          />
        ) : engine.builtin ? (
          <InlineCode text={engine.installHint} />
        ) : (
          <CommandField
            id={`command-${engine.id}`}
            label="Engine command"
            value={[engine.launch.command, ...engine.launch.args].join(" ")}
            readOnly
          />
        )}
        {engine.account && (
          <span className="text-meta text-muted-foreground">
            Install the engine or set its executable in Edit account, then use this account's
            sign-in command.
          </span>
        )}
      </div>
    </details>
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
  return (
    <div className="grid gap-3">
      {engine.models.length > 0 && (
        <ul className="flex flex-wrap gap-1" aria-label={`${engine.label} models`}>
          {engine.models.map((model) => (
            <li key={model.id}>
              <Badge variant="default" title={model.description ?? undefined}>
                {model.name}
              </Badge>
            </li>
          ))}
        </ul>
      )}
      <ModelDiscovery engine={engine} />
    </div>
  );
}

function DriverChoice({ engine, action }: { engine: Engine; action: GuardedAction }) {
  const [changedFrom, setChangedFrom] = useState<EngineDriver | null>(null);
  const [failure, setFailure] = useState<Failure | null>(null);
  const [conflict, setConflict] = useState(false);
  const choices = driverChoices(engine);
  const [first, second] = choices;
  if (!first || !second) return null;
  return (
    <div className="grid gap-2 border-t border-border pt-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="flex items-center gap-1.5 font-medium text-ui">
          Driver
          <Hint label="About drivers">
            A driver is how Vataha talks to {engine.label}. A change applies to new tasks and chats;
            existing Sessions keep their driver.
          </Hint>
        </span>
        <Segmented
          label={`${engine.label} driver`}
          options={[
            { value: first.driver, label: first.label },
            { value: second.driver, label: second.label },
          ]}
          value={engine.driver}
          disabled={action.busy || conflict}
          onValueChange={(driver) => {
            if (driver === engine.driver) return;
            void action.run(
              async () => {
                setFailure(null);
                const from = engine.driver;
                const updated = await api.engines.setDriver(engine.id, {
                  driver,
                  expectedRevision: engine.revision,
                });
                applyLocally({ t: "engine.updated", engine: updated });
                setChangedFrom(from);
              },
              (error) => {
                setFailure(describeFailure(error));
                setConflict(
                  error instanceof ApiError &&
                    error.status === 409 &&
                    error.message === REVISION_CONFLICT,
                );
              },
            );
          }}
        />
      </div>
      <details className="text-meta text-muted-foreground">
        <summary className="w-fit cursor-pointer">What each driver supports</summary>
        <ul className="mt-2 grid gap-2">
          {choices.map((choice) => (
            <li key={choice.driver}>
              <span className="font-medium text-foreground">{choice.label}:</span> {choice.sentence}
            </li>
          ))}
        </ul>
      </details>
      <div aria-live="polite" className="text-meta">
        {failure ? (
          <div role="alert" className="grid gap-2 text-danger-foreground">
            <FailureMessage failure={failure} />
            {conflict && (
              <Button
                variant="outline"
                disabled={action.busy}
                onClick={() =>
                  void action.run(
                    async () => {
                      store(await api.engines.list());
                      setConflict(false);
                      setFailure(null);
                    },
                    (error) => setFailure(describeFailure(error)),
                  )
                }
              >
                Reload latest
              </Button>
            )}
          </div>
        ) : changedFrom && changedFrom !== engine.driver ? (
          <p className="text-muted-foreground">
            Saved. Sessions already started keep the {DRIVER_LABEL[changedFrom]} driver; new tasks
            and chats use {DRIVER_LABEL[engine.driver]}.
          </p>
        ) : null}
      </div>
    </div>
  );
}

function CustomEngineMenu({ engine, action }: { engine: Engine; action: GuardedAction }) {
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
        actionGuard={action}
        open={confirming}
        onOpenChange={setConfirming}
        title={`Remove ${engine.label}?`}
        confirmLabel="Remove engine"
        onConfirm={async () => {
          await api.engines.removeCustom(engine.id, engine.revision);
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

function QuotaDetails({ engine }: { engine: Engine }) {
  const quota = engine.quota;
  return (
    <div className="grid min-w-0 gap-2 break-words border-t border-border pt-3 text-meta">
      <h3 className="font-medium text-ui">Account quota</h3>
      {!quota?.pools.length ? (
        <span className="text-muted-foreground">Not reported by this engine.</span>
      ) : (
        <>
          <span className="text-muted-foreground">
            Last reported {new Date(quota.checkedAt).toLocaleString()}
          </span>
          {quota.pools.map((pool) => (
            <div key={pool.poolId} className="grid gap-1">
              <span className="font-medium">
                {pool.label ?? pool.poolId}
                {pool.state ? ` · ${pool.state}` : ""}
              </span>
              {pool.description && <span>{pool.description}</span>}
              {pool.meters.map((meter) => (
                <div
                  key={meter.meterId}
                  className="flex flex-wrap gap-x-3 gap-y-1 text-muted-foreground"
                >
                  <span>{meter.label ?? meter.meterId}</span>
                  {meter.usedPercent != null && <span>{meter.usedPercent}% used</span>}
                  {meter.used != null && (
                    <span>
                      Used {meter.used} {meter.unit ?? ""}
                    </span>
                  )}
                  {meter.limit != null && (
                    <span>
                      Limit {meter.limit} {meter.unit ?? ""}
                    </span>
                  )}
                  {meter.remaining != null && (
                    <span>
                      Remaining {meter.remaining} {meter.unit ?? ""}
                    </span>
                  )}
                  {meter.window && <span>Window {meter.window}</span>}
                  <span>
                    {meter.resetsAt ? `Resets ${meter.resetsAt}` : "Reset time not reported"}
                  </span>
                </div>
              ))}
            </div>
          ))}
        </>
      )}
    </div>
  );
}
