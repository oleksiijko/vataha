-- Flows (docs/ARCHITECTURE.md, section 10).
-- own_worktree: a hidden block task with a worktree of its own, branched from the tip of its
--               flow card's branch (a race contender), instead of sharing the flow card's.

ALTER TABLE tasks ADD COLUMN own_worktree INTEGER NOT NULL DEFAULT 0 CHECK (own_worktree IN (0, 1));
CREATE INDEX flow_runs_status ON flow_runs (status);
