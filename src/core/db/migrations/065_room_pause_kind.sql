-- Why a room is paused, as a kind the UI reads instead of matching the reason's words:
-- 'user' (someone paused it), 'wake-limit' (the room stopped itself at a wake limit,
-- src/core/rooms/wake.ts) or 'other'. NULL while the room is not paused.
ALTER TABLE rooms ADD COLUMN pause_kind TEXT
  CHECK (pause_kind IN ('user', 'wake-limit', 'other'));

-- Rooms paused before this column: the wake limits paused with these two sentences; every
-- other pause came from the pause route, that is, from someone.
UPDATE rooms
SET pause_kind = CASE
  WHEN pause_reason LIKE 'Agents woke each other % times in a row without you.'
    OR pause_reason LIKE '@% was woken % times in the last hour.' THEN 'wake-limit'
  ELSE 'user'
END
WHERE paused = 1;
