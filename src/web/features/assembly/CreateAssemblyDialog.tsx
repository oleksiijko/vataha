import { type NewAssemblyPart, newAssemblySchema, type Task } from "@shared/contracts";
import { ASSEMBLY_PARTS_MAX, CONTRACT_MAX, PROMPT_MAX, TITLE_MAX } from "@shared/limits";
import { useMutation } from "@tanstack/react-query";
import { PlusIcon, Trash2Icon } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { Link, useNavigate } from "react-router";
import { api } from "@/lib/api";
import { applyLocally, queryClient, STATE_KEY, useAgents, useSettings } from "@/lib/data";
import { describeFailure } from "@/lib/failure";
import { useKeepFocus } from "@/lib/keep-focus";
import { Button } from "@/ui/button";
import { Checkbox } from "@/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/ui/dialog";
import { FailureMessage } from "@/ui/failure";
import { Field, fieldControlProps } from "@/ui/field";
import { IconButton } from "@/ui/icon-button";
import { Input } from "@/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/ui/select";
import { ListSkeleton } from "@/ui/states";
import { Switch } from "@/ui/switch";
import { Textarea } from "@/ui/textarea";

import { getSplitDraft, saveSplitDraft } from "./split-drafts";

interface CreateAssemblyDialogProps {
  sourceTask: Task;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCloseAutoFocus?: (event: Event) => void;
  /** Break down can supply an editable proposal through the same form. */
  initialParts?: NewAssemblyPart[];
  initialContract?: string;
}

/** The source stays unchanged. Its draft survives closing and page unmounts until creation. */
export function CreateAssemblyDialog({
  sourceTask,
  open,
  onOpenChange,
  onCloseAutoFocus,
  initialParts,
  initialContract = "",
}: CreateAssemblyDialogProps) {
  const id = useId();
  const agents = useAgents();
  const settings = useSettings();
  const navigate = useNavigate();
  const saved = getSplitDraft(sourceTask.id);
  const submitting = useRef(false);
  const [parts, setParts] = useState<NewAssemblyPart[]>(
    () =>
      saved?.parts ??
      initialParts ?? [
        { ref: "part-1", title: "", prompt: "", dependsOn: [] },
        { ref: "part-2", title: "", prompt: "", dependsOn: [] },
      ],
  );
  const nextRef = useRef(parts.length + 1);
  const [contract, setContract] = useState(saved?.contract ?? initialContract);
  const [baseBranch, setBaseBranch] = useState(saved?.baseBranch ?? "");
  const [start, setStart] = useState(saved?.start ?? false);
  useEffect(() => {
    saveSplitDraft(sourceTask.id, { parts, contract, baseBranch, start });
  }, [sourceTask.id, parts, contract, baseBranch, start]);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [form, setForm] = useState<HTMLFormElement | null>(null);
  const restoreFocus = useKeepFocus(form);
  const defaultSetting = settings.data?.defaultAgentId;
  const defaultAgent =
    sourceTask.agentId ?? (typeof defaultSetting === "string" ? defaultSetting : "");
  const mutation = useMutation({
    mutationFn: api.assemblies.create,
    onError: () => {
      requestAnimationFrame(() => form?.querySelector<HTMLElement>("[data-create-error]")?.focus());
    },
    onSettled: () => {
      submitting.current = false;
    },
    onSuccess: async (assembly) => {
      saveSplitDraft(sourceTask.id, null);
      applyLocally({ t: "assembly.updated", assembly });
      // Creation answers the assembly only; read its new card and part tasks before navigating.
      await queryClient.invalidateQueries({ queryKey: STATE_KEY });
      onOpenChange(false);
      navigate(`/tasks/${assembly.taskId}`);
    },
  });
  const edit = (ref: string, patch: Partial<NewAssemblyPart>) =>
    setParts((current) => current.map((part) => (part.ref === ref ? { ...part, ...patch } : part)));
  return (
    <Dialog
      open={open}
      onOpenChange={(value) => {
        if (!submitting.current) onOpenChange(value);
      }}
    >
      <DialogContent
        className="max-h-[90dvh] max-w-2xl overflow-y-auto"
        onCloseAutoFocus={onCloseAutoFocus}
      >
        <form
          ref={setForm}
          className="grid min-w-0 gap-4"
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            if (submitting.current) return;
            const input = {
              sourceTaskId: sourceTask.id,
              contract,
              baseBranch: baseBranch.trim() || undefined,
              start,
              parts: parts.map((part) => ({
                ...part,
                title: part.title?.trim() || undefined,
                agentId: part.agentId ?? defaultAgent,
              })),
            };
            const parsed = newAssemblySchema.safeParse(input);
            const problems: Record<string, string> = {};
            if (!parsed.success)
              for (const issue of parsed.error.issues)
                problems[issue.path.join(".")] ??= issue.message;
            for (const [index, part] of input.parts.entries())
              if (!agents.data?.some((agent) => agent.id === part.agentId))
                problems[`parts.${index}.agentId`] = "Choose an agent from the list.";
            setErrors(problems);
            if (!parsed.success || Object.keys(problems).length > 0) {
              requestAnimationFrame(() =>
                form?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus(),
              );
              return;
            }
            submitting.current = true;
            mutation.mutate(parsed.data);
          }}
        >
          <DialogHeader>
            <DialogTitle>Split into parts</DialogTitle>
            <DialogDescription>The source task stays as it is.</DialogDescription>
          </DialogHeader>
          {agents.isPending && <ListSkeleton rows={2} />}
          {agents.error && (
            <div role="alert">
              <FailureMessage failure={describeFailure(agents.error)} />
              <Button variant="outline" onClick={() => void agents.refetch()}>
                Load agents again
              </Button>
            </div>
          )}
          {agents.data?.length === 0 && (
            <p className="text-ui">
              Create an agent first.{" "}
              <Link className="underline" to="/agents?new=1">
                Go to Agents
              </Link>
            </p>
          )}
          {settings.error && (
            <div role="alert" className="text-ui">
              <FailureMessage failure={describeFailure(settings.error)} />
              <Button variant="ghost" onClick={() => void settings.refetch()}>
                Read settings again
              </Button>
            </div>
          )}
          <fieldset className="grid min-w-0 gap-3" disabled={mutation.isPending}>
            <legend className="mb-2 text-ui font-medium">
              Parts · {parts.length} / {ASSEMBLY_PARTS_MAX}
            </legend>
            {parts.map((part, index) => {
              const prefix = `parts.${index}`;
              const fieldId = `${id}-${part.ref}`;
              return (
                <div
                  key={part.ref}
                  data-focus-row={part.ref}
                  data-testid="draft-part"
                  className="grid min-w-0 gap-3 rounded-lg border border-border p-3"
                >
                  <div className="flex items-center justify-between">
                    <h3 className="text-ui font-medium">Part {index + 1}</h3>
                    <IconButton
                      label={`Remove part ${index + 1}`}
                      size="icon-sm"
                      disabledReason={parts.length === 1 ? "Keep at least one part" : undefined}
                      onClick={() => {
                        setParts((current) =>
                          current
                            .filter((entry) => entry.ref !== part.ref)
                            .map((entry) => ({
                              ...entry,
                              dependsOn: entry.dependsOn.filter((ref) => ref !== part.ref),
                            })),
                        );
                        // The dialog's focus trap may reach Close before the list observer runs.
                        requestAnimationFrame(restoreFocus);
                      }}
                    >
                      <Trash2Icon />
                    </IconButton>
                  </div>
                  <Field
                    id={`${fieldId}-title`}
                    label="Title"
                    labelNote="optional"
                    error={errors[`${prefix}.title`]}
                  >
                    <Input
                      {...fieldControlProps(`${fieldId}-title`, errors[`${prefix}.title`])}
                      value={part.title ?? ""}
                      maxLength={TITLE_MAX}
                      onChange={(event) => edit(part.ref, { title: event.target.value })}
                    />
                  </Field>
                  <Field id={`${fieldId}-prompt`} label="Prompt" error={errors[`${prefix}.prompt`]}>
                    <Textarea
                      {...fieldControlProps(`${fieldId}-prompt`, errors[`${prefix}.prompt`])}
                      rows={3}
                      value={part.prompt}
                      maxLength={PROMPT_MAX}
                      onChange={(event) => edit(part.ref, { prompt: event.target.value })}
                    />
                  </Field>
                  <Field id={`${fieldId}-agent`} label="Agent" error={errors[`${prefix}.agentId`]}>
                    <Select
                      value={part.agentId ?? defaultAgent}
                      onValueChange={(agentId) => edit(part.ref, { agentId })}
                    >
                      <SelectTrigger
                        {...fieldControlProps(`${fieldId}-agent`, errors[`${prefix}.agentId`])}
                        className="w-full"
                      >
                        <SelectValue placeholder="Choose an agent" />
                      </SelectTrigger>
                      <SelectContent>
                        {agents.data?.map((agent) => (
                          <SelectItem key={agent.id} value={agent.id}>
                            {agent.name}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </Field>
                  {parts.length > 1 && (
                    <fieldset className="grid gap-2">
                      <legend className="mb-1 text-meta text-muted-foreground">Wait for</legend>
                      {parts
                        .filter((other) => other.ref !== part.ref)
                        .map((other) => (
                          <div key={other.ref} className="flex min-w-0 items-center gap-2">
                            <Checkbox
                              id={`${fieldId}-dep-${other.ref}`}
                              checked={part.dependsOn.includes(other.ref)}
                              onCheckedChange={(checked) =>
                                edit(part.ref, {
                                  dependsOn:
                                    checked === true
                                      ? [...part.dependsOn, other.ref]
                                      : part.dependsOn.filter((ref) => ref !== other.ref),
                                })
                              }
                            />
                            <label
                              className="min-w-0 break-words text-ui"
                              htmlFor={`${fieldId}-dep-${other.ref}`}
                            >
                              {other.title || `Part ${parts.indexOf(other) + 1}`}
                            </label>
                          </div>
                        ))}
                    </fieldset>
                  )}
                  {errors[`${prefix}.dependsOn`] && (
                    <p role="alert" className="text-meta text-danger-foreground">
                      {errors[`${prefix}.dependsOn`]}
                    </p>
                  )}
                </div>
              );
            })}
            {errors.parts && (
              <p role="alert" className="text-ui text-danger-foreground">
                {errors.parts}
              </p>
            )}
            <Button
              variant="outline"
              className="w-fit"
              disabled={parts.length >= ASSEMBLY_PARTS_MAX}
              onClick={() => {
                let ref = `part-${nextRef.current++}`;
                while (parts.some((part) => part.ref === ref)) ref = `part-${nextRef.current++}`;
                setParts((current) => [...current, { ref, title: "", prompt: "", dependsOn: [] }]);
              }}
            >
              <PlusIcon />
              {parts.length >= ASSEMBLY_PARTS_MAX
                ? `Limit of ${ASSEMBLY_PARTS_MAX} parts`
                : "Add part"}
            </Button>
          </fieldset>
          <Field
            id={`${id}-contract`}
            label="Contract"
            hint="Running parts get later changes at their next turn."
            error={errors.contract}
          >
            <Textarea
              {...fieldControlProps(`${id}-contract`, errors.contract, true)}
              value={contract}
              onChange={(event) => setContract(event.target.value)}
              maxLength={CONTRACT_MAX}
              rows={4}
              disabled={mutation.isPending}
            />
          </Field>
          <Field
            id={`${id}-base`}
            label="Base branch"
            labelNote="optional"
            hint="Leave blank to use the project's current local branch."
            error={errors.baseBranch}
          >
            <Input
              {...fieldControlProps(`${id}-base`, errors.baseBranch, true)}
              value={baseBranch}
              onChange={(event) => setBaseBranch(event.target.value)}
              disabled={mutation.isPending}
            />
          </Field>
          <div className="flex items-center justify-between gap-2">
            <label htmlFor={`${id}-start`} className="text-ui">
              Start parts after the base checks pass
            </label>
            <Switch
              id={`${id}-start`}
              checked={start}
              onCheckedChange={setStart}
              disabled={mutation.isPending}
            />
          </div>
          {mutation.error && (
            <div
              role="alert"
              tabIndex={-1}
              data-create-error
              className="text-ui text-danger-foreground"
            >
              <FailureMessage failure={describeFailure(mutation.error)} />
            </div>
          )}
          <DialogFooter>
            <Button
              size="lg"
              variant="outline"
              disabled={mutation.isPending}
              onClick={() => onOpenChange(false)}
            >
              Cancel
            </Button>
            <Button
              size="lg"
              type="submit"
              disabled={mutation.isPending || agents.isPending || !agents.data?.length}
            >
              {mutation.isPending ? "Creating…" : "Create integration"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
