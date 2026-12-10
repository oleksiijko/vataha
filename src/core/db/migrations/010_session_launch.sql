-- What `SessionManager.create` was given, so a session created by an earlier run of the
-- core can start its engine again (resume after a restart) with the same choices.
ALTER TABLE sessions ADD COLUMN model TEXT;
ALTER TABLE sessions ADD COLUMN engine_mode TEXT;
ALTER TABLE sessions ADD COLUMN autonomy TEXT NOT NULL DEFAULT 'ask';
ALTER TABLE sessions ADD COLUMN role TEXT NOT NULL DEFAULT 'crew';
ALTER TABLE sessions ADD COLUMN preamble TEXT;
ALTER TABLE sessions ADD COLUMN agent_id TEXT;
