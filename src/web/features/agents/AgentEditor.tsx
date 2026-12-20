import { type Agent, agentColorSchema, type Engine } from "@shared/contracts";
import { INSTRUCTIONS_MAX } from "@shared/limits";
import { REVISION_CONFLICT } from "@shared/revision";
import { useQueryClient } from "@tanstack/react-query";
import { TriangleAlert } from "lucide-react";
import { type FormEvent, type ReactNode, useEffect, useId, useRef, useState } from "react";
import { Link } from "react-router";
import { AgentRecordSection } from "@/features/advisor/AgentRecordSection";
import { autonomyHelp, driverChoices } from "@/features/settings/engine-status";
import { ModelDiscovery } from "@/features/settings/ModelDiscovery";
import { ApiError, api } from "@/lib/api";
import { useCurrentProject } from "@/lib/current-project";
import { applyLocally, reloadAfterConflict, STATE_KEY } from "@/lib/data";
import { describeFailure } from "@/lib/failure";
import { type GuardedAction, useGuardedAction } from "@/lib/guarded-action";
import { Button } from "@/ui/button";
import { ConfirmDialog } from "@/ui/confirm-dialog";
import { Hint } from "@/ui/help";
import { AgentAvatar, EngineGlyph } from "@/ui/identity";
import { InlineCode } from "@/ui/inline-code";
import { Input } from "@/ui/input";
import { Truncated } from "@/ui/layout";
import { Segmented } from "@/ui/segmented";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/ui/select";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from "@/ui/sheet";
import { Textarea } from "@/ui/textarea";
import {
  type AgentDraft,
  autonomyChoices,
  COLOR_LABEL,
  type DraftErrors,
  type DraftField,
  draftFrom,
  type EngineReadiness,
  engineReadiness,
  modeChoices,
  newDraft,
  rebaseDraft,
  toNewAgent,
  toPatch,
  validateDraft,
  withEngine,
  withModel,
} from "./agent-form";
import { SkillsPicker } from "./SkillsPicker";

/** The Select value standing for "no choice: the engine's default". */
const DEFAULT = "__engine-default__";

const READINESS_SUFFIX: Record<EngineReadiness["kind"], string> = {
  ready: "",
  missing: "",
  unchecked: " — not checked yet",
  not_installed: " — not installed",
  signed_out: " — not signed in",
  problem: " — needs attention",
};

type AgentEditorProps = {
  open: boolean;
  /** null makes a new agent. */
  agent: Agent | null;
  agents: readonly Agent[];
  engines: readonly Engine[];
  onClose: () => void;
  onDelete?: (agent: Agent) => void;
  onCreated?: (agent: Agent) => void;
  initialDraft?: AgentDraft;
  projectId?: string;
};

/**
 * The right sheet for a new or existing agent. Escape, the backdrop and the close button ask
 * before they discard unsaved changes; Cancel discards them.
 */
export function AgentEditor({
  open,
  agent,
  agents,
  engines,
  onClose,
  onDelete,
  onCreated,
  initialDraft,
  projectId,
}: AgentEditorProps) {
  const dirty = useRef(false);
  const [asking, setAsking] = useState(false);
  const actionGuard = useGuardedAction();
  return (
    <>
      <Sheet
        open={open}
        onOpenChange={(next) =>
          !next && !actionGuard.isRunning() && (dirty.current ? setAsking(true) : onClose())
        }
      >
        <SheetContent className="gap-0 p-0">
          {open && (
            <EditorForm
              key={agent?.id ?? "new"}
              agent={agent}
              agents={agents}
              engines={engines}
              onClose={onClose}
              onDelete={onDelete}
              onCreated={onCreated}
              initialDraft={initialDraft}
              projectId={projectId}
              actionGuard={actionGuard}
              onDirtyChange={(next) => {
                dirty.current = next;
              }}
            />
          )}
        </SheetContent>
      </Sheet>
      <ConfirmDialog
        open={asking}
        onOpenChange={setAsking}
        title="Discard changes?"
        confirmLabel="Discard changes"
        onConfirm={async () => onClose()}
      >
        <p>Your changes to {agent ? <bdi>{agent.name}</bdi> : "the new agent"} are not saved.</p>
      </ConfirmDialog>
    </>
  );
}

function EditorForm({
  agent,
  agents,
  engines,
  onClose,
  onDelete,
  onCreated,
  initialDraft,
  projectId,
  actionGuard,
  onDirtyChange,
}: Omit<AgentEditorProps, "open"> & {
  onDirtyChange: (dirty: boolean) => void;
  actionGuard: GuardedAction;
}) {
  const formId = useId();
  const currentProject = useCurrentProject();
  const queryClient = useQueryClient();
  // Where the draft started: the patch carries only what the user changed since then.
  const [start, setStart] = useState(() => ({
    revision: agent?.revision ?? null,
    draft: agent ? draftFrom(agent) : (initialDraft ?? newDraft(engines, agents)),
  }));
  const [draft, setDraft] = useState<AgentDraft>(start.draft);
  const [touched, setTouched] = useState<ReadonlySet<DraftField>>(new Set());
  const [submitted, setSubmitted] = useState(false);
  const [serverErrors, setServerErrors] = useState<DraftErrors>({});
  const [failure, setFailure] = useState<string | null>(null);
  const saving = actionGuard.busy;
  const fields = useRef<Partial<Record<DraftField, HTMLElement | null>>>({});

  // A new agent picks an engine as soon as the engine list arrives.
  useEffect(() => {
    if (!agent && draft.engineId === "" && engines.length > 0) {
      const engineId = newDraft(engines, agents).engineId;
      setDraft((current) => ({ ...current, engineId }));
      setStart((current) => ({ ...current, draft: { ...current.draft, engineId } }));
    }
  }, [agent, agents, draft.engineId, engines]);

  const engine = engines.find((e) => e.id === draft.engineId);
  const changedElsewhere = agent !== null && agent.revision !== start.revision;
  const dirty = toPatch(start.draft, draft) !== null;
  useEffect(() => onDirtyChange(dirty), [dirty, onDirtyChange]);
  const reload = () => {
    if (!agent) return;
    setDraft(rebaseDraft(start.draft, draft, agent));
    setStart({ revision: agent.revision, draft: draftFrom(agent) });
    setFailure(null);
  };
  const all = validateDraft(draft, { engines });
  const shown = (field: DraftField) =>
    serverErrors[field] ?? (submitted || touched.has(field) ? all[field] : undefined);
  const touch = (field: DraftField) => setTouched((current) => new Set(current).add(field));
  const change = (patch: Partial<AgentDraft>, field?: DraftField) => {
    setDraft((current) => ({ ...current, ...patch }));
    if (field) setServerErrors((current) => ({ ...current, [field]: undefined }));
    setFailure(null);
  };

  const save = async (event: FormEvent) => {
    event.preventDefault();
    event.stopPropagation();
    setSubmitted(true);
    const firstInvalid = (["name", "engineId", "instructions"] as const).find((f) => all[f]);
    if (firstInvalid) {
      fields.current[firstInvalid]?.focus();
      return;
    }
    setFailure(null);
    await actionGuard.run(
      async () => {
        if (agent) {
          const patch = toPatch(start.draft, draft);
          if (patch && start.revision !== null)
            applyLocally({
              t: "agent.updated",
              agent: await api.agents.update(agent.id, {
                ...patch,
                expectedRevision: start.revision,
              }),
            });
        } else {
          const created = await api.agents.create(toNewAgent(draft));
          applyLocally({ t: "agent.updated", agent: created });
          onCreated?.(created);
        }
        onClose();
      },
      async (error) => {
        await reloadAfterConflict(error, queryClient, { queryKey: STATE_KEY });
        if (
          error instanceof ApiError &&
          error.status === 409 &&
          error.message !== REVISION_CONFLICT
        ) {
          setServerErrors({ name: describeFailure(error).message });
          fields.current.name?.focus();
        } else {
          setFailure(describeFailure(error).message);
        }
      },
    );
  };

  const nameError = shown("name");
  const engineError = shown("engineId");
  const instructionsError = shown("instructions");
  const instructionsLength = [...draft.instructions.trim()].length;

  return (
    <form
      onSubmit={save}
      noValidate
      className="flex min-h-0 flex-1 flex-col"
      aria-labelledby={`${formId}-title`}
    >
      <SheetHeader className="border-b border-border px-5 pt-5 pb-4">
        <SheetTitle id={`${formId}-title`} className="flex items-center gap-2.5">
          <span aria-hidden="true">
            <AgentAvatar name={draft.name || "?"} color={draft.color} size="lg" />
          </span>
          <Truncated>{agent ? agent.name : "New agent"}</Truncated>
        </SheetTitle>
        <SheetDescription className="sr-only">
          {agent ? "Change how this agent works." : "Set up who works on a task."}
        </SheetDescription>
      </SheetHeader>

      <fieldset
        disabled={saving}
        className="flex min-h-0 min-w-0 flex-1 flex-col gap-5 overflow-y-auto px-5 py-4"
      >
        <Field id={`${formId}-name`} label="Name" error={nameError}>
          <Input
            id={`${formId}-name`}
            ref={(el) => {
              fields.current.name = el;
            }}
            value={draft.name}
            onChange={(event) => change({ name: event.target.value }, "name")}
            onBlur={() => touch("name")}
            placeholder="Mira"
            autoComplete="off"
            aria-invalid={nameError ? true : undefined}
            aria-describedby={nameError ? `${formId}-name-error` : undefined}
          />
        </Field>

        <fieldset className="grid gap-1.5">
          <legend className="mb-1.5 font-medium text-ui">Colour</legend>
          <div className="flex flex-wrap gap-1.5">
            {agentColorSchema.options.map((color) => (
              <label key={color} className="relative cursor-pointer">
                <input
                  type="radio"
                  name={`${formId}-color`}
                  value={color}
                  checked={draft.color === color}
                  onChange={() => change({ color })}
                  aria-label={COLOR_LABEL[color]}
                  className="peer sr-only"
                />
                <span
                  aria-hidden
                  className="flex rounded-lg p-0.5 ring-foreground transition-shadow peer-checked:ring-2 peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-ring"
                >
                  <AgentAvatar name={draft.name || COLOR_LABEL[color]} color={color} size="lg" />
                </span>
              </label>
            ))}
          </div>
        </fieldset>

        <EngineField
          id={`${formId}-engine`}
          draft={draft}
          engine={engine}
          engines={engines}
          error={engineError}
          register={(el) => {
            fields.current.engineId = el;
          }}
          onChange={(next) => {
            setDraft((current) => withEngine(current, next));
            touch("engineId");
            setFailure(null);
          }}
        />

        {engine && (
          <ModelField id={`${formId}-model`} draft={draft} engine={engine} onChange={change} />
        )}
        {engine && modeChoices(engine, draft.model).length > 0 && (
          <ModeField id={`${formId}-mode`} draft={draft} engine={engine} onChange={change} />
        )}

        <div className="grid gap-1.5">
          <div className="flex items-center gap-1.5">
            <span id={`${formId}-autonomy`} className="font-medium text-ui">
              Autonomy
            </span>
            <Hint label="About autonomy">
              {engine
                ? driverChoices(engine).find((choice) => choice.driver === engine.driver)?.sentence
                : "Choose an engine first."}
              {engine?.followsRules &&
                " Project rules apply to requests the engine sends; an engine working freely may not ask."}
            </Hint>
          </div>
          <Segmented
            label="Autonomy"
            value={draft.autonomy}
            onValueChange={(autonomy) => change({ autonomy })}
            aria-describedby={`${formId}-autonomy-help`}
            options={autonomyChoices(engine)}
            className="w-fit max-w-full flex-wrap"
          />
          <p id={`${formId}-autonomy-help`} className="text-meta text-muted-foreground">
            {autonomyHelp(engine, draft.autonomy)}
          </p>
        </div>

        <Field
          id={`${formId}-instructions`}
          label="Instructions"
          error={instructionsError}
          aside={
            instructionsLength > INSTRUCTIONS_MAX * 0.9 ? (
              <span className="text-meta text-muted-foreground tabular-nums">
                {instructionsLength.toLocaleString()} / {INSTRUCTIONS_MAX.toLocaleString()}
              </span>
            ) : (
              <span className="text-meta text-muted-foreground">Sent with every task</span>
            )
          }
        >
          <Textarea
            id={`${formId}-instructions`}
            ref={(el) => {
              fields.current.instructions = el;
            }}
            value={draft.instructions}
            onChange={(event) => change({ instructions: event.target.value }, "instructions")}
            onBlur={() => touch("instructions")}
            placeholder="Write tests first. Keep each change small."
            className="max-h-72 min-h-24"
            aria-invalid={instructionsError ? true : undefined}
            aria-describedby={instructionsError ? `${formId}-instructions-error` : undefined}
          />
        </Field>

        <SkillsPicker
          engine={engine}
          projectId={projectId ?? currentProject?.id}
          value={draft.skills}
          onChange={(skills) => change({ skills })}
        />
        {agent && <AgentRecordSection agentId={agent.id} name={agent.name} />}
      </fieldset>

      {changedElsewhere && (
        <div
          role="status"
          className="flex items-center gap-3 border-t border-border bg-warning-tint px-5 py-2 text-ui"
        >
          <p className="min-w-0 flex-1">
            This agent changed. Reload the latest settings before saving; your edited fields stay.
          </p>
          <Button variant="outline" size="sm" onClick={reload} disabled={saving}>
            Reload
          </Button>
        </div>
      )}
      {failure && (
        <p
          role="alert"
          className="border-t border-border bg-danger-tint px-5 py-2 text-ui text-danger-foreground"
        >
          Not saved: {failure}
        </p>
      )}
      <SheetFooter className="mt-0 items-center border-t border-border px-5 py-3">
        {agent && onDelete && (
          <Button
            variant="ghost"
            size="lg"
            className="mr-auto text-danger-foreground"
            onClick={() => onDelete(agent)}
            disabled={saving}
          >
            Delete
          </Button>
        )}
        <Button variant="ghost" size="lg" onClick={onClose} disabled={saving}>
          Cancel
        </Button>
        <Button type="submit" size="lg" disabled={saving}>
          {saving ? "Saving…" : agent ? "Save changes" : "Create agent"}
        </Button>
      </SheetFooter>
    </form>
  );
}

function Field({
  id,
  label,
  error,
  aside,
  children,
}: {
  id: string;
  label: string;
  error: string | undefined;
  aside?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="grid gap-1.5">
      <div className="flex items-baseline justify-between gap-2">
        <label htmlFor={id} className="font-medium text-ui">
          {label}
        </label>
        {aside}
      </div>
      {children}
      {error && (
        <p id={`${id}-error`} className="text-meta text-danger-foreground">
          {error}
        </p>
      )}
    </div>
  );
}

function EngineField({
  id,
  draft,
  engine,
  engines,
  error,
  register,
  onChange,
}: {
  id: string;
  draft: AgentDraft;
  engine: Engine | undefined;
  engines: readonly Engine[];
  error: string | undefined;
  register: (el: HTMLButtonElement | null) => void;
  onChange: (engine: Engine | undefined) => void;
}) {
  if (engines.length === 0) {
    return (
      <div className="grid gap-1.5">
        <span className="font-medium text-ui">Engine</span>
        <Notice>
          No engines are set up yet.{" "}
          <Link to="/settings#engines" className="font-medium underline underline-offset-4">
            Set one up in Settings
          </Link>
        </Notice>
      </div>
    );
  }
  const readiness = engineReadiness(engine);
  return (
    <Field id={id} label="Engine" error={error}>
      <Select
        value={draft.engineId || undefined}
        onValueChange={(value) => onChange(engines.find((e) => e.id === value))}
      >
        <SelectTrigger
          id={id}
          ref={register}
          className="w-full"
          aria-invalid={error ? true : undefined}
          aria-describedby={
            error ? `${id}-error` : readiness.kind !== "ready" ? `${id}-notice` : undefined
          }
        >
          <SelectValue placeholder="Choose an engine" />
        </SelectTrigger>
        <SelectContent>
          {engines.map((e) => (
            <SelectItem key={e.id} value={e.id} disabled={e.enabled === false}>
              <span className="flex items-center gap-2">
                <EngineGlyph engineId={e.account?.engineId ?? e.id} size="sm" />
                {e.label}
                <span className="text-muted-foreground">
                  {e.enabled === false ? " — disabled" : READINESS_SUFFIX[engineReadiness(e).kind]}
                </span>
              </span>
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {engine && readiness.kind !== "ready" && readiness.kind !== "missing" && (
        <EngineNotice id={`${id}-notice`} engine={engine} readiness={readiness} />
      )}
      {!engine && draft.engineId !== "" && (
        <Notice id={`${id}-notice`}>
          This agent's engine, {draft.engineId}, is no longer set up. Choose another.
        </Notice>
      )}
    </Field>
  );
}

/** An engine that can't run yet, said plainly next to the choice, with the fix. */
export function EngineNotice({
  id,
  engine,
  readiness,
}: {
  id: string;
  engine: Engine;
  readiness: EngineReadiness;
}) {
  const [checking, setChecking] = useState(false);
  const [checkFailure, setCheckFailure] = useState<string | null>(null);
  const check = async () => {
    setChecking(true);
    setCheckFailure(null);
    try {
      for (const next of await api.engines.refresh())
        applyLocally({ t: "engine.updated", engine: next });
    } catch (error) {
      setCheckFailure(describeFailure(error).message);
    } finally {
      setChecking(false);
    }
  };
  const label = <bdi>{engine.label}</bdi>;
  const text =
    readiness.kind === "not_installed" ? (
      <>
        {label} isn't installed on this computer, so this agent can't work yet.{" "}
        <InlineCode text={readiness.fix} />
      </>
    ) : readiness.kind === "signed_out" ? (
      <>
        {label} isn't signed in, so this agent can't work yet. <InlineCode text={readiness.fix} />
      </>
    ) : readiness.kind === "problem" ? (
      <>
        {label} can't run yet: <InlineCode text={readiness.message} />
      </>
    ) : (
      <>Vataha hasn't checked {label} on this computer yet.</>
    );
  return (
    <Notice id={id}>
      <span className="flex flex-col items-start gap-1.5">
        <span>{text}</span>
        <Button variant="outline" size="sm" onClick={() => void check()} disabled={checking}>
          {checking ? "Checking…" : "Check again"}
        </Button>
        {checkFailure && <span role="alert">{checkFailure}</span>}
      </span>
    </Notice>
  );
}

function Notice({ id, children }: { id?: string; children: ReactNode }) {
  return (
    <div
      id={id}
      className="flex gap-2 rounded-lg bg-warning-tint px-3 py-2 text-ui text-foreground"
    >
      <TriangleAlert
        aria-hidden
        className="mt-0.5 size-4 shrink-0 stroke-[1.5] text-warning-foreground"
      />
      <div className="min-w-0">{children}</div>
    </div>
  );
}

function ModelField({
  id,
  draft,
  engine,
  onChange,
}: {
  id: string;
  draft: AgentDraft;
  engine: Engine;
  onChange: (patch: Partial<AgentDraft>) => void;
}) {
  if (engine.models.length === 0) {
    return (
      <div className="grid gap-1">
        <span className="font-medium text-ui">Model</span>
        <p className="text-ui">{draft.model ?? "The engine's default"}</p>
        <ModelDiscovery engine={engine} />
      </div>
    );
  }
  return (
    <Field id={id} label="Model" error={undefined}>
      <ChoiceSelect
        id={id}
        value={draft.model}
        choices={engine.models}
        onChange={(model) => onChange(withModel(draft, engine, model))}
      />
      <ModelDiscovery engine={engine} />
    </Field>
  );
}

function ModeField({
  id,
  draft,
  engine,
  onChange,
}: {
  id: string;
  draft: AgentDraft;
  engine: Engine;
  onChange: (patch: Partial<AgentDraft>) => void;
}) {
  const choices = modeChoices(engine, draft.model);
  const chosen = choices.find((mode) => mode.id === draft.engineMode);
  // On the command line the modes are reasoning efforts, each model taking its own.
  const effort = engine.driver === "exec";
  return (
    <Field id={id} label={effort ? "Effort" : "Mode"} error={undefined}>
      <ChoiceSelect
        id={id}
        value={draft.engineMode}
        choices={choices}
        onChange={(engineMode) => onChange({ engineMode })}
      />
      <p className="text-meta text-muted-foreground">
        {chosen?.description ??
          (effort
            ? `How hard ${engine.label} thinks by default.`
            : `How ${engine.label} works by default.`)}
      </p>
    </Field>
  );
}

function ChoiceSelect({
  id,
  value,
  choices,
  onChange,
}: {
  id: string;
  value: string | null;
  choices: Engine["models"];
  onChange: (value: string | null) => void;
}) {
  return (
    <Select
      value={value ?? DEFAULT}
      onValueChange={(next) => onChange(next === DEFAULT ? null : next)}
    >
      <SelectTrigger id={id} className="w-full">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value={DEFAULT}>The engine's default</SelectItem>
        {value !== null && !choices.some((choice) => choice.id === value) && (
          <SelectItem value={value}>{value} (no longer listed)</SelectItem>
        )}
        {choices.map((choice) => (
          <SelectItem key={choice.id} value={choice.id}>
            {choice.name}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
