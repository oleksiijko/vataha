-- Keep retry identity separate from editable Task fields. Never store a second prompt.
CREATE TABLE task_creation_keys (
  creation_key TEXT PRIMARY KEY,
  request_hash TEXT NOT NULL,
  task_id TEXT NOT NULL UNIQUE REFERENCES tasks(id) ON DELETE CASCADE
);
