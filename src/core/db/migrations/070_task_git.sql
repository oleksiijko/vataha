-- Git status and pull requests of tasks (docs/ARCHITECTURE.md, section 21).
--
-- git:          where the task's branch stands (taskGitSchema), read from git; NULL until
--               read and when the task has no branch.
-- pull_request: the pull request opened from the task (pullRequestSchema): provider, number,
--               URL, repository, base and its last known state.
ALTER TABLE tasks ADD COLUMN git TEXT CHECK (git IS NULL OR json_valid(git));
ALTER TABLE tasks ADD COLUMN pull_request TEXT CHECK (pull_request IS NULL OR json_valid(pull_request));
-- Files copyFiles placed in the task's worktree (paths from the repository's top): never
-- counted as uncommitted, never to be committed or pushed (section 21).
ALTER TABLE tasks ADD COLUMN copied_files TEXT CHECK (copied_files IS NULL OR json_valid(copied_files));
