-- A confirmed setup start keeps its agent configuration through workspace and slot waits.
CREATE TABLE task_start_agents (
  task_id TEXT PRIMARY KEY REFERENCES tasks(id) ON DELETE CASCADE,
  agent TEXT NOT NULL
);
ALTER TABLE sessions ADD COLUMN agent_revision INTEGER;
