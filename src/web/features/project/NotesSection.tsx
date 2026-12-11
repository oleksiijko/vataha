import type { NoteView } from "@shared/contracts";
import { TITLE_MAX } from "@shared/limits";
import { useDeferredValue, useRef, useState } from "react";
import { useNotes } from "@/lib/data";
import { describeFailure } from "@/lib/failure";
import { useKeepFocus } from "@/lib/keep-focus";
import { Button } from "@/ui/button";
import { Input } from "@/ui/input";
import { Truncated } from "@/ui/layout";
import { EmptyState, ErrorState, ListSkeleton } from "@/ui/states";
import { NoteSheet } from "./NoteSheet";
import { NOTE_KINDS } from "./notes-model";

export function NotesSection({
  projectId,
  adding,
  onAdded,
}: {
  projectId: string;
  adding: boolean;
  onAdded: () => void;
}) {
  const [search, setSearch] = useState("");
  const deferred = useDeferredValue(search);
  const query = useNotes(projectId, deferred);
  const [selected, setSelected] = useState<NoteView | null>(null);
  const page = useRef<HTMLDivElement>(null);
  const restoreFocus = useKeepFocus(page);
  const note = query.data?.find((entry) => entry.id === selected?.id) ?? selected;
  return (
    <div ref={page} className="grid gap-6">
      <Input
        type="search"
        aria-label="Search notes"
        placeholder="Search notes"
        value={search}
        maxLength={TITLE_MAX}
        onChange={(event) => setSearch(event.target.value)}
      />
      {query.isPending ? (
        <ListSkeleton withLeading={false} rows={6} />
      ) : query.error ? (
        <ErrorState
          title="Could not load notes"
          description={describeFailure(query.error).message}
          details={describeFailure(query.error).details ?? undefined}
          action={
            <Button variant="outline" onClick={() => void query.refetch()}>
              Try again
            </Button>
          }
        />
      ) : query.data.length === 0 ? (
        <EmptyState
          headline={search ? "No notes match" : "No notes yet. Agents add them as they work."}
          className="py-10"
        />
      ) : (
        NOTE_KINDS.map(({ kind, label }) => {
          const notes = query.data.filter((entry) => entry.kind === kind);
          if (notes.length === 0) return null;
          return (
            <section key={kind} aria-label={label}>
              <h2 className="mb-2 text-title-sm">{label}</h2>
              <ul className="divide-y divide-border border-y border-border">
                {notes.map((entry) => (
                  <li key={entry.id} data-focus-row={entry.id}>
                    <button
                      type="button"
                      className="grid min-h-14 w-full gap-1 rounded-md px-2 py-3 text-left hover:bg-accent"
                      onClick={() => setSelected(entry)}
                    >
                      <Truncated className="font-medium text-ui">{entry.title}</Truncated>
                      <span className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-meta text-muted-foreground">
                        {entry.refs[0] && (
                          <Truncated className="min-w-0 font-mono">{entry.refs[0].path}</Truncated>
                        )}
                        {entry.freshness === "stale" && <span>may be outdated</span>}
                        {entry.freshness === "unchecked" && <span>freshness not checked</span>}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          );
        })
      )}
      {(adding || note) && (
        <NoteSheet
          key={adding ? "new" : note?.id}
          projectId={projectId}
          note={adding ? null : note}
          onClose={() => {
            setSelected(null);
            onAdded();
          }}
          restoreFocus={restoreFocus}
        />
      )}
    </div>
  );
}
