import type { Project } from "@shared/contracts";
import { useState } from "react";
import { ApiError, api } from "@/lib/api";
import { applyLocally } from "@/lib/data";
import { sortErrors } from "@/lib/form-errors";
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
import { nameError, pathError } from "./project-form";

type AddProjectDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Called with the new project once the core has it (it is already in the store). */
  onCreated: (project: Project) => void;
};

type Errors = { path?: string | undefined; name?: string | undefined };

/**
 * Adds a project: a folder on this computer where agents work. Shared by every screen with
 * an "Add project" button. The core's refusals (no such folder, a file, already a project,
 * inside Vataha's data folder) are shown under the path.
 */
export function AddProjectDialog({ open, onOpenChange, onCreated }: AddProjectDialogProps) {
  const [path, setPath] = useState("");
  const [name, setName] = useState("");
  const [errors, setErrors] = useState<Errors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const close = (next: boolean) => {
    if (busy) return;
    if (!next) {
      setPath("");
      setName("");
      setErrors({});
      setFormError(null);
    }
    onOpenChange(next);
  };

  const submit = async () => {
    const found: Errors = {
      path: pathError(path) ?? undefined,
      name: nameError(name, false) ?? undefined,
    };
    setErrors(found);
    setFormError(null);
    if (found.path || found.name) return;
    setBusy(true);
    try {
      const project = await api.projects.create({
        path: path.trim(),
        ...(name.trim() ? { name: name.trim() } : {}),
      });
      applyLocally({ t: "project.updated", project });
      setBusy(false);
      close(false);
      onCreated(project);
    } catch (error) {
      setBusy(false);
      if (error instanceof ApiError && (error.status === 400 || error.status === 409)) {
        // Every refusal of this request is about the folder, unless the core names the name.
        const sorted = sortErrors(error.message, (field) =>
          field === "path" || field === "name" ? field : null,
        );
        setErrors({
          path: sorted.fields.path ?? sorted.form ?? undefined,
          name: sorted.fields.name,
        });
        return;
      }
      setFormError(error instanceof Error ? error.message : String(error));
    }
  };

  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>Add project</DialogTitle>
          <DialogDescription>A folder on this computer where agents can work.</DialogDescription>
        </DialogHeader>
        <form
          noValidate
          className="grid gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          <fieldset disabled={busy} className="grid gap-4">
            <Field
              id="project-path"
              label="Folder"
              hint="The full path, for example ~/code/my-app."
              error={errors.path}
            >
              <Input
                {...fieldControlProps("project-path", errors.path, true)}
                value={path}
                onChange={(event) => {
                  setPath(event.target.value);
                  setErrors((current) => ({ ...current, path: undefined }));
                }}
                className="font-mono text-mono"
                autoComplete="off"
                spellCheck={false}
              />
            </Field>
            <Field
              id="project-name"
              label="Name"
              labelNote="Optional"
              hint="Leave empty to use the folder's name."
              error={errors.name}
            >
              <Input
                {...fieldControlProps("project-name", errors.name, true)}
                value={name}
                onChange={(event) => {
                  setName(event.target.value);
                  setErrors((current) => ({ ...current, name: undefined }));
                }}
                autoComplete="off"
              />
            </Field>
          </fieldset>
          {formError && (
            <p role="alert" className="text-ui text-danger-foreground">
              Not added: {formError}
            </p>
          )}
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              size="lg"
              disabled={busy}
              onClick={() => close(false)}
            >
              Cancel
            </Button>
            <Button type="submit" size="lg" disabled={busy}>
              {busy ? "Adding…" : "Add project"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
