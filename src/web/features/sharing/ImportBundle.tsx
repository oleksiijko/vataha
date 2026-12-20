// Adapted from agetor (MIT). See THIRD_PARTY_NOTICES.md.
import { skillEngine } from "@shared/agent-skills";
import type { ImportResult } from "@shared/config";
import type { Engine } from "@shared/contracts";
import { engineKind, KNOWN_ENGINE_KINDS } from "@shared/engine-kind";
import { LEGACY_BUNDLE_FORMAT } from "@shared/legacy-bundle";
import { BUNDLE_MAX_BYTES } from "@shared/limits";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Upload } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { EngineNotice } from "@/features/agents/AgentEditor";
import { AgentSummary } from "@/features/agents/AgentSummary";
import { engineReadiness } from "@/features/agents/agent-form";
import { ApiError, api } from "@/lib/api";
import { readAgain, STATE_KEY, useEngines } from "@/lib/data";
import { describeFailure } from "@/lib/failure";
import type { GuardedAction } from "@/lib/guarded-action";
import { Badge } from "@/ui/badge";
import { Button } from "@/ui/button";
import { Checkbox } from "@/ui/checkbox";
import { ConfirmDialog } from "@/ui/confirm-dialog";
import {
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/ui/dialog";
import { FailureMessage } from "@/ui/failure";
import { CommandField, Field } from "@/ui/field";
import { Hint } from "@/ui/help";
import { InlineCode } from "@/ui/inline-code";
import { fieldClass } from "@/ui/input";
import { Textarea } from "@/ui/textarea";

export function ImportBundle({
  guard,
  onClose,
  onDirtyChange,
  onUncertainChange,
}: {
  guard: GuardedAction;
  onClose: () => void;
  onDirtyChange: (dirty: boolean) => void;
  onUncertainChange: (uncertain: boolean) => void;
}) {
  const engines = useEngines();
  const client = useQueryClient();
  const fileInput = useRef<HTMLInputElement>(null);
  const [raw, setRaw] = useState("");
  const [agentsOnly, setAgentsOnly] = useState(false);
  const [replacement, setReplacement] = useState<string | null>(null);
  const [settledText, setSettledText] = useState("");
  const [mapping, setMapping] = useState<Record<string, string>>({});
  const [failure, setFailure] = useState<unknown>(null);
  const [mustReview, setMustReview] = useState(false);
  const [lost, setLost] = useState<{
    request: { document: unknown; engineMapping: Record<string, string>; fingerprint: string };
    changed: boolean;
  } | null>(null);
  const [safeRetry, setSafeRetry] = useState(false);
  useEffect(() => onUncertainChange(lost !== null), [lost, onUncertainChange]);
  useEffect(() => {
    onDirtyChange(raw.length > 0);
  }, [raw, onDirtyChange]);
  useEffect(() => {
    const timer = setTimeout(() => setSettledText(raw), 300);
    return () => clearTimeout(timer);
  }, [raw]);
  const parsed = useMemo((): { document: unknown; error: string | null } => {
    if (!settledText.trim()) return { document: undefined, error: null };
    try {
      return { document: JSON.parse(settledText), error: null };
    } catch {
      return {
        document: undefined,
        error: "This is not valid JSON yet. Paste a complete JSON bundle.",
      };
    }
  }, [settledText]);
  const legacy =
    parsed.document &&
    typeof parsed.document === "object" &&
    "format" in parsed.document &&
    parsed.document.format === LEGACY_BUNDLE_FORMAT &&
    "pipelines" in parsed.document &&
    Array.isArray(parsed.document.pipelines) &&
    parsed.document.pipelines.length
      ? parsed.document
      : null;
  const document = agentsOnly && legacy ? { ...legacy, pipelines: [] } : parsed.document;
  const preview = useQuery({
    queryKey: ["bundle-preview", settledText, mapping, agentsOnly],
    queryFn: ({ signal }) =>
      api.sharing.import({ document, dryRun: true, engineMapping: mapping }, signal),
    enabled: parsed.document !== undefined && raw === settledText,
    retry: false,
    placeholderData: (previous, query) =>
      query?.queryKey[1] === settledText && query?.queryKey[3] === agentsOnly
        ? previous
        : undefined,
  });
  const acceptText = (text: string) => {
    if (new TextEncoder().encode(text).byteLength > BUNDLE_MAX_BYTES) {
      setFailure(
        new Error("A bundle must be 2 MB or smaller. Choose a smaller file or paste less text."),
      );
      return;
    }
    setAgentsOnly(false);
    setRaw(text);
    setMapping({});
    setFailure(null);
    setMustReview(false);
  };
  const readFile = (files: FileList | null) => {
    if (!files || guard.isRunning()) return;
    if (files.length !== 1) {
      setFailure(new Error("Choose one bundle file at a time."));
      return;
    }
    const file = files[0];
    if (!file) return;
    void guard.run(async () => {
      if (file.size > BUNDLE_MAX_BYTES)
        throw new Error("A bundle must be 2 MB or smaller. Choose a smaller file.");
      const text = await file.slice(0, BUNDLE_MAX_BYTES + 1).text();
      if (raw.length > 0 && text !== raw) setReplacement(text);
      else acceptText(text);
    }, setFailure);
  };
  const current =
    raw === settledText && !preview.isFetching && !preview.isError && !preview.isPlaceholderData
      ? preview.data
      : undefined;
  const canApply =
    current &&
    !current.plan.problems.length &&
    current.plan.agents.length + current.plan.flows.length > 0 &&
    !mustReview &&
    !lost &&
    !failure &&
    !guard.busy;
  const confirm = () => {
    if (!canApply || !current) return;
    void guard.run(
      async () => {
        const result = await api.sharing.import({
          document,
          dryRun: false,
          engineMapping: mapping,
          fingerprint: current.fingerprint,
        });
        await readAgain(client, { queryKey: STATE_KEY });
        const created = [...result.plan.agents, ...result.plan.flows].filter(
          (row) => row.action !== "skip",
        ).length;
        toast.success(
          created
            ? `Imported ${created} ${created === 1 ? "item" : "items"}`
            : "Everything is already present",
        );
        onClose();
      },
      async (error) => {
        setMustReview(true);
        setFailure(error);
        if (!(error instanceof ApiError && error.status >= 400)) {
          setLost({
            request: {
              document,
              engineMapping: mapping,
              fingerprint: current.fingerprint,
            },
            changed: false,
          });
          setSafeRetry(false);
        }
        try {
          await readAgain(client, { queryKey: STATE_KEY });
        } catch (refreshError) {
          setFailure(refreshError);
        }
      },
    );
  };
  const previewAgain = () =>
    void guard.run(async () => {
      if (lost) {
        const next = await api.sharing.import({ ...lost.request, dryRun: true });
        const changed =
          next.fingerprint !== lost.request.fingerprint || next.plan.problems.length > 0;
        if (changed) {
          setLost({ ...lost, changed: true });
          setFailure(null);
          await readAgain(client, { queryKey: STATE_KEY });
          return;
        }
        setLost(null);
        setSafeRetry(true);
      }
      const fresh = await preview.refetch();
      if (fresh.isError) throw fresh.error;
      setMustReview(false);
      setFailure(null);
    }, setFailure);
  return (
    <DialogContent
      className="flex max-h-[90dvh] max-w-2xl flex-col overflow-hidden"
      data-testid="import-bundle"
      onDragOver={(event) => {
        if (event.dataTransfer.types.includes("Files")) {
          event.preventDefault();
          event.dataTransfer.dropEffect = "copy";
        }
      }}
      onDrop={(event) => {
        if (
          !(event.target instanceof Element) ||
          event.target.closest('[data-slot="dialog-content"]') !== event.currentTarget
        )
          return;
        event.preventDefault();
        event.stopPropagation();
        readFile(event.dataTransfer.files);
      }}
    >
      <DialogHeader>
        <DialogTitle>Import crew</DialogTitle>
        <DialogDescription className="sr-only">
          Choose, drop or paste a bundle, review it, then confirm.
        </DialogDescription>
      </DialogHeader>
      <div className="min-h-0 overflow-y-auto pr-1">
        <fieldset disabled={guard.busy} className="min-w-0 space-y-4">
          <p className="rounded-lg bg-warning-tint p-3 text-ui text-warning-foreground">
            Third-party content: review instructions and commands before running this crew.
            Importing saves settings; it does not run commands.
          </p>
          <div className="flex items-center gap-2">
            <Button variant="outline" onClick={() => fileInput.current?.click()}>
              <Upload />
              Choose file
            </Button>
            <span className="text-meta text-muted-foreground">
              Vataha or .agetor.json · 2 MB max
            </span>
            <input
              ref={fileInput}
              type="file"
              accept=".json,application/json"
              className="sr-only"
              aria-label="Bundle file"
              onChange={(event) => {
                readFile(event.target.files);
                event.target.value = "";
              }}
            />
          </div>
          <Field
            id="bundle-text"
            label="Paste a bundle"
            error={raw === settledText ? (parsed.error ?? undefined) : undefined}
          >
            <Textarea
              id="bundle-text"
              rows={3}
              value={raw}
              onChange={(event) => acceptText(event.target.value)}
              className="max-h-36 font-mono text-meta"
              placeholder='{"format":"vataha",…}'
              spellCheck={false}
            />
          </Field>
          {legacy && raw === settledText && (
            <label htmlFor="agents-only" className="flex items-center gap-2 text-ui">
              <Checkbox
                id="agents-only"
                checked={agentsOnly}
                disabled={Boolean(lost)}
                onCheckedChange={(checked) => setAgentsOnly(checked === true)}
              />
              Import only agents from this file
            </label>
          )}
          {(raw !== settledText || preview.isFetching) && raw.trim() && (
            <p role="status" className="text-ui text-muted-foreground">
              Preparing preview…
            </p>
          )}
          {preview.isError && raw === settledText && (
            <div role="alert">
              <FailureMessage failure={describeFailure(preview.error)} />
              <Button variant="outline" onClick={previewAgain}>
                Retry
              </Button>
            </div>
          )}
          {raw === settledText && preview.data && (
            <>
              <fieldset className="space-y-2">
                <legend className="mb-2 font-medium text-ui">
                  Engine mapping{" "}
                  <Hint label="About engine mapping">
                    Agents use engines installed on this computer. Known engine kinds must match.
                    Mapping an unknown kind resets its model, mode and extra arguments; the preview
                    shows the result.
                  </Hint>
                </legend>
                {preview.data.plan.engines.map((source) => (
                  <Field
                    key={source.id}
                    id={`engine-map-${source.id}`}
                    label={source.label}
                    labelNote={source.kind ?? "Unknown kind"}
                  >
                    <select
                      id={`engine-map-${source.id}`}
                      className={`${fieldClass} h-8 px-2`}
                      value={
                        (Object.hasOwn(mapping, source.id)
                          ? mapping[source.id]
                          : source.targetId) ?? ""
                      }
                      onChange={(event) => {
                        setMapping((previous) => ({
                          ...previous,
                          [source.id]: event.target.value,
                        }));
                        setFailure(null);
                        setMustReview(false);
                      }}
                    >
                      <option value="" disabled>
                        Choose a local engine
                      </option>
                      {(engines.data ?? [])
                        .filter(
                          (engine) =>
                            !source.kind ||
                            !KNOWN_ENGINE_KINDS.has(source.kind) ||
                            engineKind(engine) === source.kind,
                        )
                        .map((engine) => (
                          <option key={engine.id} value={engine.id}>
                            {engine.label} ·{" "}
                            {engine.driver === "exec" ? "Command line" : "Agent protocol"}
                          </option>
                        ))}
                    </select>
                  </Field>
                ))}
                {engines.isError && (
                  <div role="alert">
                    <FailureMessage failure={describeFailure(engines.error)} />
                  </div>
                )}
              </fieldset>
              {current && <ImportPreview result={current} />}
            </>
          )}
          {lost && (
            <div
              role="status"
              className="space-y-2 rounded-lg bg-warning-tint p-3 text-ui text-warning-foreground"
            >
              <p className="font-medium">This import may have completed.</p>
              <p>
                {lost.changed
                  ? "The refreshed plan changed. Check Agents and Flows before starting another import."
                  : "Preview again to check the attempted import before retrying."}
              </p>
            </div>
          )}
          {safeRetry && (
            <p role="status" className="text-ui">
              Nothing was created: the same plan is still importable. Review it before confirming
              again.
            </p>
          )}
          {failure !== null && (
            <div role="alert" className="space-y-2">
              <FailureMessage failure={describeFailure(failure)} />
            </div>
          )}
          {(mustReview || lost) && !lost?.changed && (
            <Button variant="outline" onClick={previewAgain}>
              Preview again
            </Button>
          )}
        </fieldset>
      </div>
      <ConfirmDialog
        open={replacement !== null}
        onOpenChange={(open) => {
          if (!open) setReplacement(null);
        }}
        title="Replace this bundle?"
        confirmLabel="Replace bundle"
        actionGuard={guard}
        onConfirm={async () => {
          if (replacement !== null) acceptText(replacement);
        }}
      >
        <p>The current input and engine mapping will be discarded.</p>
      </ConfirmDialog>
      <DialogFooter className="shrink-0 border-t border-border pt-3">
        <Button variant="ghost" size="lg" disabled={guard.busy} onClick={onClose}>
          Cancel
        </Button>
        <Button size="lg" disabled={!canApply} onClick={confirm}>
          {guard.busy ? "Working…" : "Confirm import"}
        </Button>
      </DialogFooter>
    </DialogContent>
  );
}

function ImportPreview({ result }: { result: ImportResult }) {
  const engines = useEngines().data ?? [];
  const { plan } = result;
  const counts = [...plan.agents, ...plan.flows];
  return (
    <section aria-label="Import preview" className="space-y-3 text-ui [overflow-wrap:anywhere]">
      <p className="font-medium">
        {counts.filter((row) => row.action !== "skip").length} to create ·{" "}
        {counts.filter((row) => row.action === "skip").length} already present
      </p>
      {plan.problems.length > 0 && (
        <div role="alert" className="rounded-lg bg-danger-tint p-3 text-danger-foreground">
          <p className="font-medium">
            Resolve these before importing. Nothing will be created yet.
          </p>
          <ul className="mt-1 list-inside list-disc">
            {plan.problems.map((problem) => (
              <li key={problem}>{problem}</li>
            ))}
          </ul>
        </div>
      )}
      {plan.warnings.length > 0 && (
        <ul className="space-y-1 rounded-lg bg-warning-tint p-3 text-warning-foreground">
          {plan.warnings.map((warning) => (
            <li key={warning}>{warning}</li>
          ))}
        </ul>
      )}
      {plan.engines.map((source) => {
        const engine = engines.find((entry) => entry.id === source.targetId);
        const readiness = engineReadiness(engine);
        return engine && readiness.kind !== "ready" ? (
          <EngineNotice
            key={source.id}
            id={`import-readiness-${source.id}`}
            engine={engine}
            readiness={readiness}
          />
        ) : null;
      })}
      {plan.agents.map((agent) => (
        <div key={agent.key} className="space-y-2">
          <ImportAgentWarnings
            agent={agent}
            engine={engines.find((entry) => entry.id === agent.engineId)}
          />
          <details className="rounded-lg border border-border p-3">
            <summary className="cursor-pointer">
              <Badge variant="outline">
                {agent.action === "skip" ? "Already present" : "Create agent"}
              </Badge>{" "}
              <bdi>{agent.finalName}</bdi>
            </summary>
            <AgentSummary
              settings={{ ...agent, name: agent.finalName }}
              engine={engines.find((engine) => engine.id === agent.engineId)}
            />
            {agent.args.length > 0 && (
              <div className="mt-2 space-y-1">
                <p className="font-medium">Extra engine arguments</p>
                <InlineCode text={JSON.stringify(agent.args)} />
              </div>
            )}
          </details>
        </div>
      ))}
      {plan.flows.map((flow) => (
        <div key={flow.finalName} className="space-y-3 rounded-lg border border-border p-3">
          <details>
            <summary className="cursor-pointer">
              <Badge variant="outline">
                {flow.action === "skip" ? "Already present" : "Create flow"}
              </Badge>{" "}
              <bdi>{flow.finalName}</bdi> · {flow.graph.blocks.length} blocks
            </summary>
            <pre className="mt-3 max-h-64 overflow-auto whitespace-pre-wrap font-mono text-meta">
              {JSON.stringify(flow.graph, null, 2)}
            </pre>
          </details>
          {flow.graph.blocks
            .filter((block) => block.type === "command")
            .map((block) => (
              <CommandField
                key={block.id}
                id={`import-command-${encodeURIComponent(flow.finalName)}-${block.id}`}
                label={`${flow.finalName} · ${block.name}`}
                value={block.command}
                readOnly
              />
            ))}
        </div>
      ))}
      {counts.length === 0 && plan.problems.length === 0 && (
        <p className="text-muted-foreground">This bundle has no agents or flows.</p>
      )}
    </section>
  );
}

function ImportAgentWarnings({
  agent,
  engine,
}: {
  agent: ImportResult["plan"]["agents"][number];
  engine: Engine | undefined;
}) {
  const supported = !!engine && skillEngine(engine) !== null;
  const discovery = useQuery({
    queryKey: ["engine-skills", engine?.id, undefined],
    queryFn: ({ signal }) => api.engines.skills(engine?.id ?? "", undefined, signal),
    enabled: supported && agent.skills.length > 0,
    staleTime: 30_000,
    retry: false,
  });
  const warnings: string[] = [];
  if (engine && agent.model && !engine.models.some((model) => model.id === agent.model))
    warnings.push(
      `Requested model "${agent.model}" is not in the local catalog. Verify it before running.`,
    );
  if (agent.skills.length) {
    if (!supported) warnings.push("This engine ignores skill selections.");
    else if (discovery.isPending) warnings.push("Checking local skills…");
    else if (discovery.isError)
      warnings.push(`Could not check local skills: ${describeFailure(discovery.error).message}`);
    else {
      warnings.push(...discovery.data.warnings);
      for (const skill of agent.skills)
        if (!discovery.data.skills.some((entry) => entry.name === skill))
          warnings.push(
            `Skill /${skill} was not found locally. It must exist in the engine's environment before running.`,
          );
    }
  }
  return warnings.length ? (
    <ul
      aria-label={`Warnings for ${agent.finalName}`}
      className="space-y-1 rounded-lg bg-warning-tint p-3 text-warning-foreground"
    >
      {warnings.map((warning) => (
        <li key={warning}>{warning}</li>
      ))}
    </ul>
  ) : null;
}
