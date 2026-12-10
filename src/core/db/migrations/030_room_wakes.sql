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

-- Message depths are absolute. Resuming a room sets this to the deepest message so far,
-- and ROOM_MAX_DEPTH is checked against (depth - depth_base): the room gets a fresh
-- budget instead of pausing again on the first wake.
ALTER TABLE rooms ADD COLUMN depth_base INTEGER NOT NULL DEFAULT 0;
