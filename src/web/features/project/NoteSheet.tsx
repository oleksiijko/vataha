import { type NoteInput, type NoteView, noteInputSchema, noteTitleKey } from "@shared/contracts";
import { NOTE_REFS_MAX } from "@shared/limits";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Plus, X } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router";
import { ApiError, api } from "@/lib/api";
import { readAgain, useAllTasks } from "@/lib/data";
import { type FieldErrors, fieldErrorsFromApi, fieldErrorsFromIssues } from "@/lib/field-errors";
import { Button } from "@/ui/button";
import { ConfirmDialog } from "@/ui/confirm-dialog";
import { CopyButton } from "@/ui/copy-button";
import { FailureMessage } from "@/ui/failure";
import { Field, fieldControlProps } from "@/ui/field";
import { IconButton } from "@/ui/icon-button";
import { Input } from "@/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/ui/select";
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@/ui/sheet";
import { Textarea } from "@/ui/textarea";
import { NOTE_KINDS, noteFileHref, noteInput } from "./notes-model";

const FIELDS = ["kind", "title", "body", "refs"] as const;

export function NoteSheet({
  projectId,
  note,
  onClose,
  restoreFocus,
}: {
  projectId: string;
  note: NoteView | null;
  onClose: () => void;
  restoreFocus: () => boolean;
}) {
  const client = useQueryClient();
  const tasks = useAllTasks().data ?? [];
  const [editing, setEditing] = useState(note === null);
  const [base, setBase] = useState(note);
  const [draft, setDraft] = useState(() => noteInput(note));
  const [errors, setErrors] = useState<FieldErrors<(typeof FIELDS)[number]>>({});
  const [discarding, setDiscarding] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const dirty = editing && JSON.stringify(draft) !== JSON.stringify(noteInput(base));
  const refresh = () => readAgain(client, { queryKey: ["notes", projectId] });
  const save = useMutation({
    mutationFn: async (input: NoteInput) => {
      const notes = await api.notes.list(projectId);
      if (!base) {
        // The agent-facing add route upserts by title; Add note must not overwrite silently.
        if (notes.some((entry) => noteTitleKey(entry.title) === noteTitleKey(input.title))) {
          const message = "A note already has this title. Edit that note or choose another title.";
          throw new ApiError(409, message, { error: message });
        }
        return api.notes.create(projectId, input);
      }
      const current = notes.find((entry) => entry.id === base.id);
      if (!current || current.updatedAt !== base.updatedAt) {
        const message = "This note changed elsewhere. Close it and open it again before saving.";
        throw new ApiError(409, message, { error: message });
      }
      return api.notes.update(base.id, input);
    },
    onSuccess: async () => {
      await refresh();
      onClose();
    },
    onError: (error) =>
      setErrors(
        fieldErrorsFromApi(error, FIELDS, (message) => {
          if (/title/i.test(message)) return "title";
          if (/file|path|refs|line|folder/i.test(message)) return "refs";
          return null;
        }),
      ),
  });
  const set = (patch: Partial<NoteInput>) => {
    setDraft((current) => ({ ...current, ...patch }));
    setErrors({});
  };
  const source = tasks.find((task) => task.id === note?.sourceTaskId);
  return (
    <>
      <Sheet
        open
        onOpenChange={(open) => {
          if (!open && !save.isPending) {
            if (dirty) setDiscarding(true);
            else onClose();
          }
        }}
      >
        <SheetContent
          aria-describedby={undefined}
          onCloseAutoFocus={(event) => {
            if (restoreFocus()) event.preventDefault();
          }}
        >
          <SheetHeader>
            <SheetTitle>{editing ? (note ? "Edit note" : "Add note") : note?.title}</SheetTitle>
          </SheetHeader>
          {editing ? (
            <form
              noValidate
              className="flex min-h-0 flex-1 flex-col gap-4"
              onSubmit={(event) => {
                event.preventDefault();
                const parsed = noteInputSchema.safeParse(draft);
                if (!parsed.success) {
                  setErrors(fieldErrorsFromIssues(parsed.error.issues, FIELDS));
                  return;
                }
                save.mutate(parsed.data);
              }}
            >
              <fieldset
                disabled={save.isPending}
                className="grid min-h-0 gap-4 overflow-y-auto px-0.5 pb-2"
              >
                <Field id="note-kind" label="Kind" error={errors.kind}>
                  <Select
                    value={draft.kind}
                    onValueChange={(value) => {
                      const kind = NOTE_KINDS.find((entry) => entry.kind === value)?.kind;
                      if (kind) set({ kind });
                    }}
                  >
                    <SelectTrigger {...fieldControlProps("note-kind", errors.kind)}>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {NOTE_KINDS.map((entry) => (
                        <SelectItem key={entry.kind} value={entry.kind}>
                          {entry.singular}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </Field>
                <Field id="note-title" label="Title" error={errors.title}>
                  <Input
                    {...fieldControlProps("note-title", errors.title)}
                    value={draft.title}
                    onChange={(event) => set({ title: event.target.value })}
                  />
                </Field>
                <Field id="note-body" label="Text" error={errors.body}>
                  <Textarea
                    {...fieldControlProps("note-body", errors.body)}
                    rows={6}
                    value={draft.body}
                    onChange={(event) => set({ body: event.target.value })}
                  />
                </Field>
                <fieldset
                  className="grid gap-2"
                  aria-labelledby="note-files-label"
                  aria-describedby={errors.refs ? "note-refs-error" : undefined}
                >
                  <span id="note-files-label" className="font-medium text-ui">
                    Files
                  </span>
                  {draft.refs.map((ref, index) => (
                    // biome-ignore lint/suspicious/noArrayIndexKey: file inputs are positional, with no row-local state
                    <div key={index} className="flex min-w-0 items-end gap-2">
                      <Field
                        id={`note-path-${index}`}
                        label={`File ${index + 1}`}
                        className="min-w-0 flex-1"
                      >
                        <Input
                          id={`note-path-${index}`}
                          value={ref.path}
                          aria-describedby={errors.refs ? "note-refs-error" : undefined}
                          aria-invalid={Boolean(errors.refs)}
                          placeholder="src/example.ts"
                          onChange={(event) =>
                            set({
                              refs: draft.refs.map((entry, position) =>
                                position === index ? { ...entry, path: event.target.value } : entry,
                              ),
                            })
                          }
                        />
                      </Field>
                      <Field id={`note-line-${index}`} label="Line" className="w-16">
                        <Input
                          id={`note-line-${index}`}
                          type="number"
                          min={1}
                          value={ref.line ?? ""}
                          onChange={(event) =>
                            set({
                              refs: draft.refs.map((entry, position) =>
                                position === index
                                  ? {
                                      path: entry.path,
                                      ...(event.target.value === ""
                                        ? {}
                                        : { line: Number(event.target.value) }),
                                    }
                                  : entry,
                              ),
                            })
                          }
                        />
                      </Field>
                      <IconButton
                        type="button"
                        label={`Remove file ${index + 1}`}
                        onClick={() =>
                          set({ refs: draft.refs.filter((_, position) => position !== index) })
                        }
                      >
                        <X />
                      </IconButton>
                    </div>
                  ))}
                  {errors.refs && (
                    <p
                      id="note-refs-error"
                      role="alert"
                      className="text-meta text-danger-foreground"
                    >
                      {errors.refs}
                    </p>
                  )}
                  <Button
                    type="button"
                    variant="outline"
                    className="justify-self-start"
                    disabled={draft.refs.length >= NOTE_REFS_MAX}
                    onClick={() => set({ refs: [...draft.refs, { path: "" }] })}
                  >
                    <Plus />
                    Add file
                  </Button>
                </fieldset>
              </fieldset>
              {errors.form && (
                <div role="alert" className="text-ui text-danger-foreground">
                  <FailureMessage
                    failure={{ message: errors.form, details: errors.details ?? null }}
                  />
                </div>
              )}
              <div className="mt-auto flex justify-end gap-2 border-t border-border pt-4">
                <Button
                  type="button"
                  variant="ghost"
                  disabled={save.isPending}
                  onClick={() => {
                    if (note) {
                      setEditing(false);
                      setDraft(noteInput(note));
                    } else onClose();
                  }}
                >
                  Cancel
                </Button>
                <Button type="submit" disabled={save.isPending}>
                  {save.isPending ? "Saving…" : "Save note"}
                </Button>
              </div>
            </form>
          ) : (
            note && (
              <>
                <div className="grid min-h-0 gap-5 overflow-y-auto">
                  {note.freshness !== "fresh" && (
                    <p className="text-meta text-muted-foreground">
                      {note.freshness === "stale" ? "may be outdated" : "freshness not checked"}
                    </p>
                  )}
                  <p className="whitespace-pre-wrap text-body [overflow-wrap:anywhere]">
                    {note.body || "No additional text."}
                  </p>
                  {note.refs.length > 0 && (
                    <section aria-label="Files">
                      <h3 className="mb-2 font-medium">Files</h3>
                      <ul className="grid gap-2">
                        {note.refs.map((ref) => (
                          <li
                            key={`${ref.path}:${ref.line}`}
                            className="flex min-w-0 items-center gap-1"
                          >
                            {note.sourceTaskId ? (
                              <Link
                                className="min-w-0 break-all rounded-sm font-mono text-mono underline underline-offset-4"
                                to={noteFileHref(note.sourceTaskId, ref.path)}
                              >
                                {ref.path}
                                {ref.line ? `:${ref.line}` : ""}
                              </Link>
                            ) : (
                              <>
                                <code className="min-w-0 break-all font-mono text-mono">
                                  {ref.path}
                                  {ref.line ? `:${ref.line}` : ""}
                                </code>
                                <CopyButton text={ref.path} label={`Copy ${ref.path}`} />
                              </>
                            )}
                          </li>
                        ))}
                      </ul>
                    </section>
                  )}
                  <div className="text-meta text-muted-foreground">
                    {note.sourceTaskId ? (
                      <>
                        Written in{" "}
                        <Link
                          className="rounded-sm text-foreground underline underline-offset-4"
                          to={`/tasks/${note.sourceTaskId}`}
                        >
                          {source?.title ?? "Open source task"}
                        </Link>
                      </>
                    ) : note.author === "agent" ? (
                      "Written by an agent · task removed"
                    ) : (
                      "Written by you"
                    )}
                  </div>
                </div>
                <div className="mt-auto flex justify-between border-t border-border pt-4">
                  <Button
                    variant="ghost"
                    className="text-danger-foreground"
                    onClick={() => setDeleting(true)}
                  >
                    Delete
                  </Button>
                  <Button
                    onClick={() => {
                      setBase(note);
                      setDraft(noteInput(note));
                      setEditing(true);
                    }}
                  >
                    Edit
                  </Button>
                </div>
              </>
            )
          )}
        </SheetContent>
      </Sheet>
      <ConfirmDialog
        open={discarding}
        onOpenChange={setDiscarding}
        title="Discard changes?"
        confirmLabel="Discard changes"
        onConfirm={async () => onClose()}
      >
        <p>Your unsaved note will be lost.</p>
      </ConfirmDialog>
      <ConfirmDialog
        open={deleting}
        onOpenChange={setDeleting}
        title="Delete this note?"
        confirmLabel="Delete note"
        onFocusLost={restoreFocus}
        onConfirm={async () => {
          if (!note) return;
          await api.notes.remove(note.id);
          await refresh();
          onClose();
        }}
      >
        <p>The note is removed from this project.</p>
      </ConfirmDialog>
    </>
  );
}
