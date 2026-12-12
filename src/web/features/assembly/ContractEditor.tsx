import { type Assembly, type AssemblyPatch, assemblyPatchSchema } from "@shared/contracts";
import { CONTRACT_MAX } from "@shared/limits";
import { useMutation } from "@tanstack/react-query";
import { useId, useRef, useState } from "react";
import { Callout } from "@/features/settings/parts";
import { api } from "@/lib/api";
import { applyLocally, queryClient, reloadAfterConflict } from "@/lib/data";
import { describeFailure } from "@/lib/failure";
import { Button } from "@/ui/button";
import { FailureMessage } from "@/ui/failure";
import { Field, fieldControlProps } from "@/ui/field";
import { Textarea } from "@/ui/textarea";

export function ContractEditor({ assembly, readOnly }: { assembly: Assembly; readOnly: boolean }) {
  const id = useId();
  const busy = useRef(false);
  const [start, setStart] = useState(assembly.contract);
  const [draft, setDraft] = useState(assembly.contract);
  const [invalid, setInvalid] = useState<string>();
  const mutation = useMutation({
    mutationFn: (patch: AssemblyPatch) => api.assemblies.update(assembly.taskId, patch),
    onError: (error) => reloadAfterConflict(error, queryClient, {}),
    onSettled: () => {
      busy.current = false;
    },
    onSuccess: (updated) => {
      applyLocally({ t: "assembly.updated", assembly: updated });
      setStart(updated.contract);
      setDraft(updated.contract);
    },
  });
  if (assembly.contract !== start && draft === start) {
    setStart(assembly.contract);
    setDraft(assembly.contract);
  }
  const changedElsewhere = assembly.contract !== start;
  const hint = "Running parts get the change at their next turn.";
  return (
    <form
      className="grid gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        if (readOnly || busy.current || changedElsewhere) return;
        const parsed = assemblyPatchSchema.safeParse({
          contract: draft,
          expectedRevision: assembly.revision,
        });
        if (!parsed.success) {
          setInvalid(parsed.error.issues[0]?.message);
          return;
        }
        setInvalid(undefined);
        busy.current = true;
        mutation.mutate(parsed.data);
      }}
    >
      <Field id={id} label="Contract" hint={hint} error={invalid}>
        <Textarea
          {...fieldControlProps(id, invalid, hint)}
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          maxLength={CONTRACT_MAX}
          rows={7}
          disabled={mutation.isPending}
          readOnly={readOnly}
        />
      </Field>
      {changedElsewhere && (
        <Callout tone="warning">
          <span>The contract changed in another window.</span>
          <Button
            variant="outline"
            size="sm"
            className="w-fit"
            onClick={() => {
              setStart(assembly.contract);
              setDraft(assembly.contract);
            }}
          >
            Reload contract
          </Button>
        </Callout>
      )}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-meta text-muted-foreground">
          {draft.length.toLocaleString()} / {CONTRACT_MAX.toLocaleString()}
        </span>
        {!readOnly && (
          <Button
            type="submit"
            variant="outline"
            disabled={draft === start || mutation.isPending || changedElsewhere}
          >
            {mutation.isPending ? "Saving…" : "Save contract"}
          </Button>
        )}
      </div>
      {mutation.error && (
        <div role="alert" className="text-ui text-danger-foreground">
          <FailureMessage failure={describeFailure(mutation.error)} />
        </div>
      )}
      {mutation.isSuccess && draft === start && (
        <p role="status" className="text-meta text-muted-foreground">
          Contract saved.
        </p>
      )}
    </form>
  );
}
