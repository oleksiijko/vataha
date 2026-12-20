-- A link groups independent worktrees. Flow and Assembly ownership stays unchanged.
ALTER TABLE tasks ADD COLUMN linked_task_ids TEXT;

CREATE TABLE task_chat_imports (
  task_id TEXT PRIMARY KEY REFERENCES tasks(id) ON DELETE CASCADE,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  source TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  agent_revision INTEGER NOT NULL,
  session_id TEXT NOT NULL,
  context TEXT,
  UNIQUE(project_id, source, session_id)
);
