import type { ImportResult } from "@shared/config";
import { BUNDLE_MAX_BYTES } from "@shared/limits";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Upload } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { AgentSummary } from "@/features/agents/AgentSummary";
import { ApiError, api } from "@/lib/api";
import { readAgain, STATE_KEY, useEngines } from "@/lib/data";
import { describeFailure } from "@/lib/failure";
import type { GuardedAction } from "@/lib/guarded-action";
import { Badge } from "@/ui/badge";
import { Button } from "@/ui/button";
import {
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/ui/dialog";
import { FailureMessage } from "@/ui/failure";
import { Field } from "@/ui/field";
import { Hint } from "@/ui/help";
import { InlineCode } from "@/ui/inline-code";
import { fieldClass } from "@/ui/input";
import { Textarea } from "@/ui/textarea";

export function ImportBundle({
  guard,
  onClose,
  onDirtyChange,
}: {
  guard: GuardedAction;
  onClose: () => void;
  onDirtyChange: (dirty: boolean) => void;
}) {
  const engines = useEngines();
  const client = useQueryClient();
  const fileInput = useRef<HTMLInputElement>(null);
  const [raw, setRaw] = useState("");
  const [settledText, setSettledText] = useState("");
  const [mapping, setMapping] = useState<Record<string, string>>({});
  const [failure, setFailure] = useState<unknown>(null);
  const [mustReview, setMustReview] = useState(false);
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
        error: "This is not valid JSON yet. Paste a complete Vataha bundle.",
      };
    }
  }, [settledText]);
  const preview = useQuery({
    queryKey: ["bundle-preview", settledText, mapping],
    queryFn: ({ signal }) =>
      api.sharing.import(
        { document: parsed.document, dryRun: true, engineMapping: mapping },
        signal,
      ),
    enabled: parsed.document !== undefined && raw === settledText,
    retry: false,
    placeholderData: (previous, query) =>
      query?.queryKey[1] === settledText ? previous : undefined,
  });
  const acceptText = (text: string) => {
    if (new TextEncoder().encode(text).byteLength > BUNDLE_MAX_BYTES) {
      setFailure(
        new Error("A bundle must be 2 MB or smaller. Choose a smaller file or paste less text."),
      );
      return;
    }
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
      acceptText(await file.slice(0, BUNDLE_MAX_BYTES + 1).text());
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
    !failure &&
    !guard.busy;
  const confirm = () => {
    if (!canApply || !current) return;
    void guard.run(
      async () => {
        const result = await api.sharing.import({
          document: parsed.document,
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
      (error) => {
        setMustReview(true);
        if (error instanceof ApiError && error.status === 409) setFailure(error);
        else
          setFailure(
            new Error(
              `${describeFailure(error).message} The import may have completed. Preview again to check before retrying.`,
            ),
          );
      },
    );
  };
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
          <div className="flex items-center gap-2">
            <Button variant="outline" onClick={() => fileInput.current?.click()}>
              <Upload />
              Choose file
            </Button>
            <span className="text-meta text-muted-foreground">or drop one here · 2 MB max</span>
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
          {(raw !== settledText || preview.isFetching) && raw.trim() && (
            <p role="status" className="text-ui text-muted-foreground">
              Preparing preview…
            </p>
          )}
          {preview.isError && raw === settledText && (
            <div role="alert">
              <FailureMessage failure={describeFailure(preview.error)} />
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
                      value={mapping[source.id] ?? source.targetId ?? ""}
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
                      {(engines.data ?? []).map((engine) => (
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
          {failure !== null && (
            <div role="alert" className="space-y-2">
              <FailureMessage failure={describeFailure(failure)} />
              {mustReview && (
                <Button
                  variant="outline"
                  onClick={() =>
                    void guard.run(async () => {
                      const fresh = await preview.refetch();
                      if (!fresh.isError) {
                        setMustReview(false);
                        setFailure(null);
                      }
                    }, setFailure)
                  }
                >
                  Preview again
                </Button>
              )}
            </div>
          )}
        </fieldset>
      </div>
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
      {plan.agents.map((agent) => (
        <details key={agent.key} className="rounded-lg border border-border p-3">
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
      ))}
      {plan.flows.map((flow) => (
        <details key={flow.finalName} className="rounded-lg border border-border p-3">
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
      ))}
      {counts.length === 0 && plan.problems.length === 0 && (
        <p className="text-muted-foreground">This bundle has no agents or flows.</p>
      )}
    </section>
  );
}
