-- Plans the setup chat proposed (docs/ARCHITECTURE.md, section 11). The `proposal` item shows
-- a plan to the user; this row is what an answer claims, so a plan is applied at most once.
-- It outlives the chat (a reset deletes the session) because it is also the link from a
-- broken-down task to its parts.
CREATE TABLE setup_proposals (
  id             TEXT PRIMARY KEY,
  session_id     TEXT REFERENCES sessions (id) ON DELETE SET NULL,
  -- The plan card; gone once the chat is reset.
  item_id        TEXT NOT NULL,
  source_task_id TEXT REFERENCES tasks (id) ON DELETE SET NULL,
  status         TEXT NOT NULL CHECK (
    status IN ('pending', 'applying', 'applied', 'failed', 'dismissed', 'cancelled', 'interrupted')
  ),
  results        TEXT CHECK (results IS NULL OR json_valid(results)),
  created_at     INTEGER NOT NULL,
  answered_at    INTEGER
);
CREATE INDEX setup_proposals_session ON setup_proposals (session_id, status);
CREATE INDEX setup_proposals_source ON setup_proposals (source_task_id);
