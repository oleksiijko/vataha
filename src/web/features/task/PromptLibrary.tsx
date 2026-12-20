import type { SavedPrompt } from "@shared/composer-tools";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { BookOpenIcon } from "lucide-react";
import { useId, useRef, useState } from "react";
import { api } from "@/lib/api";
import { reloadAfterConflict } from "@/lib/data";
import { describeFailure } from "@/lib/failure";
import { Button } from "@/ui/button";
import { ConfirmDialog } from "@/ui/confirm-dialog";
import { Dialog, DialogContent, DialogTitle, DialogTrigger } from "@/ui/dialog";
import { FailureMessage, toastFailure } from "@/ui/failure";
import { IconButton } from "@/ui/icon-button";
import { Input } from "@/ui/input";
import { Textarea } from "@/ui/textarea";

export function PromptLibrary({
  text,
  onInsert,
}: {
  text: string;
  onInsert: (text: string) => void;
}) {
  const id = useId();
  const insertion = useRef<string | null>(null);
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<SavedPrompt | null>(null);
  const [deleting, setDeleting] = useState<SavedPrompt | null>(null);
  const [busy, setBusy] = useState(false);
  const client = useQueryClient();
  const query = useQuery({
    queryKey: ["saved-prompts"],
    queryFn: ({ signal }) => api.prompts.list(signal),
    enabled: open,
  });
  async function save() {
    if (!draft || busy) return;
    setBusy(true);
    try {
      if (draft.id) await api.prompts.update(draft);
      else await api.prompts.create({ title: draft.title, text: draft.text });
      await client.invalidateQueries({ queryKey: ["saved-prompts"] });
      setDraft(null);
    } catch (error) {
      await reloadAfterConflict(error, client, { queryKey: ["saved-prompts"] });
      toastFailure("Could not save the prompt. Your draft is kept.", error);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <IconButton label="Prompts" className="w-auto px-2">
          <BookOpenIcon aria-hidden />
          <span className="@max-2xl/composer:hidden">Prompts</span>
        </IconButton>
      </DialogTrigger>
      <DialogContent
        onCloseAutoFocus={(event) => {
          if (insertion.current !== null) {
            event.preventDefault();
            onInsert(insertion.current);
            insertion.current = null;
          }
        }}
      >
        <DialogTitle>Saved prompts</DialogTitle>
        {query.isLoading && (
          <p role="status" className="text-ui text-muted-foreground">
            Loading prompts…
          </p>
        )}
        {query.error && (
          <div role="alert">
            <FailureMessage failure={describeFailure(query.error)} />
            <Button variant="ghost" onClick={() => void query.refetch()}>
              Try again
            </Button>
          </div>
        )}
        {!draft && (
          <>
            <Button
              variant="outline"
              onClick={() => setDraft({ id: "", revision: 0, title: "", text })}
            >
              Save a prompt
            </Button>
            {query.data?.length === 0 && (
              <p className="text-ui text-muted-foreground">No saved prompts yet.</p>
            )}
            <div className="max-h-80 space-y-2 overflow-auto">
              {query.data?.map((prompt) => (
                <div key={prompt.id} className="rounded-md border border-border p-3">
                  <p className="break-words text-ui font-medium">{prompt.title}</p>
                  <p className="line-clamp-3 whitespace-pre-wrap text-meta text-muted-foreground">
                    {prompt.text}
                  </p>
                  <div className="mt-2 flex flex-wrap gap-1">
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => {
                        insertion.current = prompt.text;
                        setOpen(false);
                      }}
                    >
                      Insert
                    </Button>
                    <Button size="sm" variant="ghost" onClick={() => setDraft(prompt)}>
                      Edit
                    </Button>
                    <Button size="sm" variant="ghost" onClick={() => setDeleting(prompt)}>
                      Delete
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          </>
        )}
        {draft && (
          <div className="grid gap-3">
            <label htmlFor={`${id}-name`} className="grid gap-1 text-ui">
              Name
              <Input
                id={`${id}-name`}
                value={draft.title}
                maxLength={120}
                disabled={busy}
                onChange={(event) => setDraft({ ...draft, title: event.target.value })}
              />
            </label>
            <label htmlFor={`${id}-text`} className="grid gap-1 text-ui">
              Prompt
              <Textarea
                id={`${id}-text`}
                rows={6}
                value={draft.text}
                disabled={busy}
                onChange={(event) => setDraft({ ...draft, text: event.target.value })}
              />
            </label>
            {draft.id &&
              query.data &&
              query.data.find((prompt) => prompt.id === draft.id)?.revision !== draft.revision && (
                <div role="alert" className="text-ui text-warning-foreground">
                  This prompt changed. Your draft is kept.
                  <details>
                    <summary>Latest saved prompt</summary>
                    <p>{query.data.find((prompt) => prompt.id === draft.id)?.title ?? "Deleted"}</p>
                    <pre className="max-h-40 overflow-auto whitespace-pre-wrap">
                      {query.data.find((prompt) => prompt.id === draft.id)?.text}
                    </pre>
                  </details>
                  <Button
                    variant="ghost"
                    onClick={() => {
                      const latest = query.data.find((prompt) => prompt.id === draft.id);
                      setDraft(
                        latest
                          ? { ...draft, revision: latest.revision }
                          : { ...draft, id: "", revision: 0 },
                      );
                    }}
                  >
                    Use latest revision
                  </Button>
                </div>
              )}
            <div className="flex justify-end gap-2">
              <Button variant="ghost" disabled={busy} onClick={() => setDraft(null)}>
                Cancel
              </Button>
              <Button
                disabled={busy || !draft.title.trim() || !draft.text.trim()}
                onClick={() => void save()}
              >
                {busy ? "Saving…" : "Save prompt"}
              </Button>
            </div>
          </div>
        )}
        <ConfirmDialog
          open={deleting !== null}
          onOpenChange={(value) => {
            if (!value) setDeleting(null);
          }}
          title="Delete saved prompt?"
          confirmLabel="Delete"
          onConfirm={async () => {
            if (!deleting) return;
            try {
              await api.prompts.remove(deleting);
              await client.invalidateQueries({ queryKey: ["saved-prompts"] });
            } catch (error) {
              await reloadAfterConflict(error, client, { queryKey: ["saved-prompts"] });
              const latest = client
                .getQueryData<SavedPrompt[]>(["saved-prompts"])
                ?.find((prompt) => prompt.id === deleting.id);
              setDeleting(latest ?? null);
              throw error;
            }
          }}
        >
          {deleting?.title}
        </ConfirmDialog>
      </DialogContent>
    </Dialog>
  );
}
