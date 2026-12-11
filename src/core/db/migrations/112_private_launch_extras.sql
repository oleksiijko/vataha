-- Launch secrets stay private and are copied at approval/session creation, never at reopen.
ALTER TABLE sessions ADD COLUMN launch_extras TEXT NOT NULL DEFAULT '{"args":[],"env":{}}'
  CHECK (json_valid(launch_extras));
ALTER TABLE task_start_agents ADD COLUMN launch_extras TEXT NOT NULL DEFAULT '{"args":[],"env":{}}'
  CHECK (json_valid(launch_extras));
