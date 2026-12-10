-- The Advisor reads only tasks written since the start of its period, across projects too
-- (an agent's record), so it finds them by when they were last written.
CREATE INDEX tasks_updated ON tasks (updated_at);
