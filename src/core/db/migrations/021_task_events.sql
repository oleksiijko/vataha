-- Task history for the Advisor: one row per status change and per check gate result,
-- appended in the same transaction as the change it records. The data cannot be rebuilt
-- later, so it is written from the first release on.
CREATE TABLE task_events (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id    TEXT NOT NULL REFERENCES tasks (id) ON DELETE CASCADE,
  kind       TEXT NOT NULL CHECK (kind IN ('status', 'check')),
  data       TEXT NOT NULL CHECK (json_valid(data)),
  created_at INTEGER NOT NULL
);
CREATE INDEX task_events_task ON task_events (task_id, id);
