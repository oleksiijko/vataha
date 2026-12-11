import type { NoteInput, NoteKind, NoteView } from "@shared/contracts";

export const NOTE_KINDS: readonly { kind: NoteKind; label: string; singular: string }[] = [
  { kind: "fact", label: "Facts", singular: "Fact" },
  { kind: "decision", label: "Decisions", singular: "Decision" },
  { kind: "caution", label: "Cautions", singular: "Caution" },
  { kind: "module", label: "Parts", singular: "Part" },
];

export function noteInput(note: NoteView | null): NoteInput {
  return note
    ? {
        kind: note.kind,
        title: note.title,
        body: note.body,
        refs: note.refs.map(({ path, line }) => ({
          path,
          ...(line === undefined ? {} : { line }),
        })),
      }
    : { kind: "decision", title: "", body: "", refs: [] };
}

export function noteFileHref(taskId: string, path: string): string {
  return `/tasks/${encodeURIComponent(taskId)}?${new URLSearchParams({ view: "changes", file: path })}`;
}
