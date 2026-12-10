-- Rooms: wake accounting for the loop guards (docs/ARCHITECTURE.md, section 9).

-- One row per wake delivered to a member; ROOM_MAX_WAKES_PER_HOUR counts the last hour.
-- Resuming a room deletes its rows, so the user's resume grants a fresh hour.
CREATE TABLE room_wakes (
  id       INTEGER PRIMARY KEY AUTOINCREMENT,
  room_id  TEXT NOT NULL REFERENCES rooms (id) ON DELETE CASCADE,
  task_id  TEXT NOT NULL REFERENCES tasks (id) ON DELETE CASCADE,
  woken_at INTEGER NOT NULL
);
CREATE INDEX room_wakes_member ON room_wakes (room_id, task_id, woken_at);
CREATE INDEX room_wakes_task ON room_wakes (task_id);

-- The newest message id when the room was last resumed. A wake's depth counts only
-- messages after it; older ones count as depth 0, so every resume grants exactly
-- ROOM_MAX_DEPTH chained wakes.
ALTER TABLE rooms ADD COLUMN resumed_after INTEGER NOT NULL DEFAULT 0;
