import { newProjectSchema, type Project } from "@shared/contracts";
import type * as React from "react";
import { useState } from "react";
import { api } from "@/lib/api";
import { applyLocally } from "@/lib/data";
import { type FieldErrors, fieldErrorsFromApi, fieldErrorsFromIssues } from "@/lib/field-errors";
import { Button } from "@/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/ui/dialog";
import { Field, fieldControlProps } from "@/ui/field";
import { Input } from "@/ui/input";

type AddProjectDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCreated: (project: Project) => void;
};

/** A browser cannot open a folder picker, so the hint says where to copy the path from. */
function pathHint(): string {
  const agent = typeof navigator === "undefined" ? "" : navigator.userAgent;
  if (/Mac/.test(agent)) return "In Finder, select the folder and press ⌥⌘C to copy its path.";
  if (/Windows/.test(agent))
    return "In File Explorer, right-click the folder and choose Copy as path.";
  return "In your file manager, press Ctrl+L in the folder and copy the path it shows.";
}

/** "Add project": a folder on disk, an optional name, setup and check commands. */
export function AddProjectDialog({ open, onOpenChange, onCreated }: AddProjectDialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg" data-testid="add-project-dialog">
        <DialogHeader>
          <DialogTitle>Add project</DialogTitle>
          <DialogDescription>A folder on this computer where agents work.</DialogDescription>
        </DialogHeader>
        {/* Unmounted on close, so the form starts empty every time. */}
        {open && <AddProjectForm onCancel={() => onOpenChange(false)} onCreated={onCreated} />}
      </DialogContent>
    </Dialog>
  );
}

const FIELDS = ["path", "name", "setupCommand", "checkCommand"] as const;
type ProjectField = (typeof FIELDS)[number];

const REWRITE: Partial<Record<ProjectField, string>> = {
  path: "Paste the full path of a folder, starting with / or a drive letter.",
};

/** The core's plain-sentence refusals about the folder belong under the path. */
const placeRefusal = (message: string): ProjectField | null =>
  /folder|path|file|director/i.test(message) ? "path" : null;

const CONTROL_ID: Record<ProjectField, string> = {
  path: "project-path",
  name: "project-name",
  setupCommand: "project-setup",
  checkCommand: "project-check",
};

const lastSegment = (path: string) =>
  path
    .trim()
    .replace(/[\\/]+$/, "")
    .split(/[\\/]/)
    .at(-1) ?? "";

function AddProjectForm({
  onCancel,
  onCreated,
}: {
  onCancel: () => void;
  onCreated: (project: Project) => void;
}) {
  const [values, setValues] = useState<Record<ProjectField, string>>({
    path: "",
    name: "",
    setupCommand: "",
    checkCommand: "",
  });
  const [errors, setErrors] = useState<FieldErrors<ProjectField>>({});
  const [saving, setSaving] = useState(false);

  const change = (field: ProjectField) => (event: React.ChangeEvent<HTMLInputElement>) => {
    const value = event.target.value;
    setValues((current) => ({ ...current, [field]: value }));
    setErrors((current) => ({ ...current, [field]: undefined, form: undefined }));
  };

  const showErrors = (next: FieldErrors<ProjectField>) => {
    setErrors(next);
    const first = FIELDS.find((field) => next[field] !== undefined);
    if (first) document.getElementById(CONTROL_ID[first])?.focus();
  };

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (saving) return;
    const optional = (value: string) => (value.trim() === "" ? undefined : value);
    const parsed = newProjectSchema.safeParse({
      path: values.path,
      name: optional(values.name),
      setupCommand: optional(values.setupCommand),
      checkCommand: optional(values.checkCommand),
    });
    if (!parsed.success) {
      showErrors(fieldErrorsFromIssues(parsed.error.issues, FIELDS, REWRITE));
      return;
    }
    setSaving(true);
    try {
      const project = await api.projects.create(parsed.data);
      applyLocally({ t: "project.updated", project });
      onCreated(project);
    } catch (error) {
      showErrors(fieldErrorsFromApi(error, FIELDS, placeRefusal));
    } finally {
      setSaving(false);
    }
  };

  const hint = pathHint();
  return (
    <form className="grid gap-4" onSubmit={submit} noValidate>
      <Field id="project-path" label="Folder" hint={hint} error={errors.path}>
        <Input
          {...fieldControlProps("project-path", errors.path, hint)}
          autoFocus
          spellCheck={false}
          autoComplete="off"
          placeholder="/Users/you/code/my-app"
          className="font-mono text-mono"
          value={values.path}
          onChange={change("path")}
        />
      </Field>
      <Field id="project-name" label="Name" labelNote="optional" error={errors.name}>
        <Input
          {...fieldControlProps("project-name", errors.name)}
          autoComplete="off"
          placeholder={lastSegment(values.path) || "The folder's name"}
          value={values.name}
          onChange={change("name")}
        />
      </Field>
      <Field
        id="project-setup"
        label="Setup command"
        labelNote="optional"
        hint="Runs once in each task's new copy before the agent starts."
        error={errors.setupCommand}
      >
        <Input
          {...fieldControlProps(
            "project-setup",
            errors.setupCommand,
            "Runs once in each task's new copy before the agent starts.",
          )}
          spellCheck={false}
          autoComplete="off"
          placeholder="bun install"
          className="font-mono text-mono"
          value={values.setupCommand}
          onChange={change("setupCommand")}
        />
      </Field>
      <Field
        id="project-check"
        label="Check command"
        labelNote="optional"
        hint="Runs when the agent stops; if it fails, the agent gets the output to fix."
        error={errors.checkCommand}
      >
        <Input
          {...fieldControlProps(
            "project-check",
            errors.checkCommand,
            "Runs when the agent stops; if it fails, the agent gets the output to fix.",
          )}
          spellCheck={false}
          autoComplete="off"
          placeholder="bun test"
          className="font-mono text-mono"
          value={values.checkCommand}
          onChange={change("checkCommand")}
        />
      </Field>
      {errors.form && (
        <p role="alert" className="text-ui text-danger-foreground">
          {errors.form}
        </p>
      )}
      <DialogFooter>
        <Button variant="ghost" size="lg" onClick={onCancel}>
          Cancel
        </Button>
        <Button type="submit" size="lg" disabled={saving}>
          {saving ? "Adding…" : "Add project"}
        </Button>
      </DialogFooter>
    </form>
  );
}
