-- Task columns the tasks service needs beyond the initial schema (docs/ARCHITECTURE.md, section 7).
-- access:     "write" | "read". Only one task with write access may be active in a workspace.
--             Flow blocks set it; every other task writes.
-- setup_done: set on the task that owns a worktree once the project's setup command has
--             succeeded there, so a retry after a failure runs it again and a reuse does not.

ALTER TABLE tasks ADD COLUMN access TEXT NOT NULL DEFAULT 'write';
ALTER TABLE tasks ADD COLUMN setup_done INTEGER NOT NULL DEFAULT 0 CHECK (setup_done IN (0, 1));
