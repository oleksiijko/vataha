import {
  branchTemplateInput,
  DEFAULT_BRANCH_TEMPLATE,
  type ProjectConfigView,
  renderBranchTemplate,
} from "@shared/config";
import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { api } from "@/lib/api";
import { readAgain, reloadAfterConflict } from "@/lib/data";
import { describeFailure, type Failure } from "@/lib/failure";
import { Button } from "@/ui/button";
import { FailureMessage } from "@/ui/failure";
import { Field } from "@/ui/field";
import { Hint } from "@/ui/help";
import { Input } from "@/ui/input";

export function BranchNaming({ config }: { config: ProjectConfigView }) {
  const client = useQueryClient();
  const [draft, setDraft] = useState<{ value: string; base: ProjectConfigView } | null>(null);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<Failure | null>(null);
  const value = draft?.value ?? config.effective.branchTemplate ?? DEFAULT_BRANCH_TEMPLATE;
  const parsed = branchTemplateInput.safeParse(value);
  async function save() {
    if (!draft || !parsed.success || busy) return;
    setBusy(true);
    setFailure(null);
    try {
      await api.config.update(draft.base, { branchTemplate: parsed.data });
      await readAgain(client, { queryKey: ["project-config", config.projectId] });
      setDraft(null);
    } catch (error) {
      setFailure(describeFailure(error));
      try {
        await reloadAfterConflict(error, client, {
          queryKey: ["project-config", config.projectId],
        });
      } catch (reloadError) {
        setFailure(describeFailure(reloadError));
      }
    } finally {
      setBusy(false);
    }
  }
  const stale = draft !== null && draft.base.revision !== config.revision;
  return (
    <section className="grid gap-3" aria-labelledby="branch-naming-title">
      <div className="flex items-center gap-2">
        <h2 id="branch-naming-title" className="text-title-sm">
          Branch names
        </h2>
        <Hint label="About branch names">
          Choose a prefix, use {"{slug}"} for the task title or a fixed type such as fix, and keep{" "}
          {"{id}"} for uniqueness. Applies to new branches.
        </Hint>
      </div>
      <Field
        id="branch-template"
        label="Naming template"
        error={parsed.success ? undefined : parsed.error.issues[0]?.message}
      >
        <Input
          id="branch-template"
          className="font-mono text-mono"
          value={value}
          disabled={busy}
          onChange={(event) => setDraft({ value: event.target.value, base: draft?.base ?? config })}
        />
      </Field>
      {parsed.success && (
        <output className="break-all font-mono text-mono text-muted-foreground">
          {renderBranchTemplate(parsed.data, "fix-login", "a1b2c3")}
        </output>
      )}
      {failure && (
        <div role="alert">
          <FailureMessage failure={failure} />
        </div>
      )}
      <div className="flex flex-wrap gap-2">
        <Button
          variant="outline"
          disabled={!draft || busy || !parsed.success || stale}
          onClick={() => void save()}
        >
          {busy ? "Saving…" : "Save branch names"}
        </Button>
        {draft && (
          <Button
            variant="ghost"
            disabled={busy}
            onClick={() => {
              setDraft(null);
              setFailure(null);
            }}
          >
            Reset
          </Button>
        )}
        {stale && (
          <Button variant="outline" onClick={() => setDraft({ value, base: config })}>
            Keep draft against latest settings
          </Button>
        )}
      </div>
    </section>
  );
}
