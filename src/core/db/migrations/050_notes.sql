-- Project notes: short facts about a project, tied to files (docs/ARCHITECTURE.md, section 20).

-- Freshness is computed when notes are read, never stored. `revision` is the git commit or
-- tree the note's files were checked against (null outside git). `title_key` is the title
-- trimmed, whitespace collapsed and case folded: a note with the same key replaces the old one.
-- Deleting a project deletes its notes; deleting the task that wrote one keeps the note.
CREATE TABLE notes (
  id             TEXT PRIMARY KEY,
  project_id     TEXT NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
  kind           TEXT NOT NULL,
  title          TEXT NOT NULL,
  title_key      TEXT NOT NULL,
  body           TEXT NOT NULL,
  refs           TEXT NOT NULL CHECK (json_valid(refs)),
  author         TEXT NOT NULL,
  source_task_id TEXT REFERENCES tasks (id) ON DELETE SET NULL,
  revision       TEXT,
  created_at     INTEGER NOT NULL,
  updated_at     INTEGER NOT NULL
);
CREATE UNIQUE INDEX notes_title ON notes (project_id, title_key);
CREATE INDEX notes_recent ON notes (project_id, updated_at);
CREATE INDEX notes_source_task ON notes (source_task_id);
