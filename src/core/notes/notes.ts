// Project notes (docs/ARCHITECTURE.md, section 20): short facts about a project, tied to
// files, written by agents with note_add and by the user on the Project page. A note with
// the title of an existing one is refused; freshness is computed on every read.

import {
  type Note,
  type NoteAuthor,
  type NoteInput,
  type NotePatch,
  type NoteRefInput,
  type NoteView,
  noteAuthorSchema,
  noteKindSchema,
  noteRefSchema,
  noteTitleKey,
  type Project,
} from "@shared/contracts";
import { newId, randomHex } from "@shared/ids";
import { NOTES_PER_PROJECT_MAX } from "@shared/limits";
import { revisionSchema } from "@shared/revision";
import { z } from "zod";
import type { Bus } from "../bus";
import { type Db, transaction } from "../db/db";
import { getProject, getTask, insertRow } from "../db/rows";
import { requireRevision } from "../http/revision";
import { HttpError } from "../http/server";
import { ignoresCase } from "../platform/paths";
import { checkRefs, freshnessOf } from "./files";
import { composeNotesSection, normalizeRefPath } from "./prompt";

export interface NoteFilter {
  /** Words that must all appear in the title, the text or a file path. */
  query?: string;
  /** Only notes about files at or under one of these project-relative paths. */
  paths?: readonly string[];
}

export interface NoteWriter {
  author: NoteAuthor;
  sourceTaskId: string | null;
  /** Where the refs are checked: the calling task's workspace, or the project folder. */
  folder: string;
}

export interface NoteService {
  /** The project's notes, most recently changed first, each with its freshness. */
  list(projectId: string, filter?: NoteFilter): Promise<NoteView[]>;
  /** Checks and stores a note; creation never replaces an existing title. Throws HttpError with the reason. */
  add(projectId: string, input: NoteInput, writer: NoteWriter): Promise<{ note: NoteView }>;
  /** The user's edit; the files are checked again against the project folder. */
  update(noteId: string, patch: NotePatch, writer?: NoteWriter): Promise<NoteView>;
  remove(noteId: string, expectedRevision: number): void;
  /**
   * "What earlier work established", sent after the preamble of the task's session ahead of
   * `prompt`; null when there are no notes. Throws an Error whose message is for the user.
   */
  promptSection(taskId: string, prompt: string): Promise<string | null>;
}

type NoteRow = {
  revision: number;
  id: string;
  project_id: string;
  kind: string;
  title: string;
  title_key: string;
  body: string;
  refs: string;
  author: string;
  source_task_id: string | null;
  created_at: number;
  updated_at: number;
};

const refsSchema = z.array(noteRefSchema);

function rowToNote(row: NoteRow): Note {
  let refs: unknown;
  try {
    refs = JSON.parse(row.refs);
  } catch {
    refs = null;
  }
  const parsed = z
    .object({
      kind: noteKindSchema,
      author: noteAuthorSchema,
      refs: refsSchema,
      revision: revisionSchema,
    })
    .safeParse({ kind: row.kind, author: row.author, refs, revision: row.revision });
  if (!parsed.success)
    throw new Error(`Row ${row.id} in notes is invalid: ${parsed.error.message}`);
  return {
    id: row.id,
    revision: parsed.data.revision,
    projectId: row.project_id,
    kind: parsed.data.kind,
    title: row.title,
    body: row.body,
    refs: parsed.data.refs,
    author: parsed.data.author,
    sourceTaskId: row.source_task_id,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function noteToRow(note: Note): NoteRow {
  return {
    id: note.id,
    revision: note.revision,
    project_id: note.projectId,
    kind: note.kind,
    title: note.title,
    title_key: noteTitleKey(note.title),
    body: note.body,
    refs: JSON.stringify(note.refs),
    author: note.author,
    source_task_id: note.sourceTaskId,
    created_at: note.createdAt,
    updated_at: note.updatedAt,
  };
}

const FACT_NEEDS_REF = "A fact needs at least one file in refs.";

function matchesQuery(note: Note, query: string): boolean {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const text = [note.title, note.body, ...note.refs.map((r) => r.path)].join("\n").toLowerCase();
  return words.every((word) => text.includes(word));
}

export function createNoteService(deps: { db: Db; bus: Bus }): NoteService {
  const { db, bus } = deps;

  const mustProject = (id: string): Project => {
    const project = getProject(db, id);
    if (!project) throw new HttpError(404, "No such project.");
    return project;
  };
  const invalidRows = new Set<string>();
  /** The project's notes; a row that does not parse is skipped and reported once. */
  const rowsOf = (projectId: string) =>
    db
      .query<NoteRow, [string]>(
        "SELECT * FROM notes WHERE project_id = ?1 ORDER BY updated_at DESC, rowid DESC",
      )
      .all(projectId)
      .flatMap((row) => {
        try {
          return [rowToNote(row)];
        } catch (error) {
          if (!invalidRows.has(row.id)) {
            invalidRows.add(row.id);
            console.error("[notes] skipping a note:", error);
          }
          return [];
        }
      });
  const getNote = (id: string): Note | null => {
    const row = db.query<NoteRow, [string]>("SELECT * FROM notes WHERE id = ?1").get(id);
    return row ? rowToNote(row) : null;
  };
  const byTitle = (projectId: string, title: string): Note | null => {
    const row = db
      .query<NoteRow, [string, string]>(
        "SELECT * FROM notes WHERE project_id = ?1 AND title_key = ?2",
      )
      .get(projectId, noteTitleKey(title));
    return row ? rowToNote(row) : null;
  };
  const writeRow = (note: Note) =>
    db
      .query(
        `UPDATE notes SET kind = $kind, title = $title, title_key = $title_key, body = $body,
          refs = $refs, author = $author, source_task_id = $source_task_id,
          updated_at = $updated_at, revision = $revision WHERE id = $id`,
      )
      .run(noteToRow(note));

  async function withFreshness(project: Project, notes: Note[]): Promise<NoteView[]> {
    const freshness = await freshnessOf(project.path, notes);
    return notes.map((note) => ({ ...note, freshness: freshness.get(note.id) ?? "unchecked" }));
  }

  async function list(projectId: string, filter: NoteFilter = {}): Promise<NoteView[]> {
    const project = mustProject(projectId);
    let notes = rowsOf(projectId);
    const query = filter.query?.trim();
    if (query) notes = notes.filter((note) => matchesQuery(note, query));
    const paths = (filter.paths ?? []).map(normalizeRefPath).filter((p) => p !== "");
    if (paths.length > 0) {
      const fold = ignoresCase(project.path) ? (p: string) => p.toLowerCase() : (p: string) => p;
      const wanted = paths.map(fold);
      notes = notes.filter((note) =>
        note.refs.some((ref) => {
          const path = fold(ref.path);
          return wanted.some((p) => path === p || path.startsWith(`${p}/`));
        }),
      );
    }
    return withFreshness(project, notes);
  }

  async function add(projectId: string, input: NoteInput, writer: NoteWriter) {
    const project = mustProject(projectId);
    if (input.kind === "fact" && input.refs.length === 0) throw new HttpError(400, FACT_NEEDS_REF);
    const refs = await checkRefs(writer.folder, input.refs);
    // Everything from here is synchronous, so two adds of one title cannot interleave.
    const note = transaction(db, () => {
      const now = Date.now();
      const existing = byTitle(projectId, input.title);
      if (existing) throw new HttpError(409, "A note with this title already exists.");
      const fields = {
        kind: input.kind,
        title: input.title,
        body: input.body,
        refs,
        author: writer.author,
        sourceTaskId: writer.sourceTaskId,
        updatedAt: now,
      };
      const count =
        db
          .query<{ n: number }, [string]>("SELECT COUNT(*) AS n FROM notes WHERE project_id = ?1")
          .get(projectId)?.n ?? 0;
      if (count >= NOTES_PER_PROJECT_MAX) {
        throw new HttpError(
          409,
          `The project already has ${NOTES_PER_PROJECT_MAX} notes, the most it keeps. Edit or delete a note first.`,
        );
      }
      const created: Note = { id: newId(), revision: 1, projectId, createdAt: now, ...fields };
      insertRow(db, "notes", noteToRow(created));
      return created;
    });
    bus.emit("notes.updated", { projectId });
    const [view] = await withFreshness(project, [note]);
    if (!view) throw new Error("unreachable");
    return { note: view };
  }

  async function update(noteId: string, patch: NotePatch, writer?: NoteWriter): Promise<NoteView> {
    const note = getNote(noteId);
    if (!note) throw new HttpError(404, "No such note.");
    const project = mustProject(note.projectId);
    if (
      writer &&
      (!writer.sourceTaskId || getTask(db, writer.sourceTaskId)?.projectId !== project.id)
    ) {
      throw new HttpError(404, "No such note in this project.");
    }
    requireRevision(note.revision, patch.expectedRevision);
    const kind = patch.kind ?? note.kind;
    const wantedRefs: readonly NoteRefInput[] = patch.refs ?? note.refs;
    if (kind === "fact" && wantedRefs.length === 0) throw new HttpError(400, FACT_NEEDS_REF);
    // Saving checks the note again: its files must exist now, and are hashed anew.
    const refs = await checkRefs(writer?.folder ?? project.path, wantedRefs);
    const next = transaction(db, () => {
      const current = getNote(noteId);
      if (!current) throw new HttpError(404, "No such note.");
      requireRevision(current.revision, patch.expectedRevision);
      const title = patch.title ?? current.title;
      const clash = byTitle(current.projectId, title);
      if (clash && clash.id !== current.id) {
        throw new HttpError(409, `Another note is already called "${clash.title}".`);
      }
      const updated: Note = {
        ...current,
        revision: current.revision + 1,
        ...(writer ? { author: writer.author, sourceTaskId: writer.sourceTaskId } : {}),
        kind,
        title,
        body: patch.body ?? current.body,
        refs,
        updatedAt: Math.max(Date.now(), current.updatedAt + 1),
      };
      writeRow(updated);
      return updated;
    });
    bus.emit("notes.updated", { projectId: next.projectId });
    const [view] = await withFreshness(project, [next]);
    if (!view) throw new Error("unreachable");
    return view;
  }

  function remove(noteId: string, expectedRevision: number): void {
    const projectId = transaction(db, () => {
      const note = getNote(noteId);
      if (!note) throw new HttpError(404, "No such note.");
      requireRevision(note.revision, expectedRevision);
      db.query("DELETE FROM notes WHERE id = ?1").run(noteId);
      return note.projectId;
    });
    bus.emit("notes.updated", { projectId });
  }

  async function promptSection(taskId: string, prompt: string): Promise<string | null> {
    try {
      const task = getTask(db, taskId);
      const project = task ? getProject(db, task.projectId) : null;
      if (!project) return null;
      const notes = await list(project.id);
      if (notes.length === 0) return null;
      return composeNotesSection({
        notes,
        prompt,
        ignoreCase: ignoresCase(project.path),
        nonce: randomHex(4),
      });
    } catch (error) {
      console.error(`[notes] could not read the notes for task ${taskId}:`, error);
      throw new Error("Project notes could not be read, so this task started without them.");
    }
  }

  return { list, add, update, remove, promptSection };
}
