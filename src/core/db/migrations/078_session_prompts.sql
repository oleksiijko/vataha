-- A before-turn gate may hold input whose chat text differs, or has no chat item at all.
-- Keep that input independently of the display, including across a core restart.
CREATE TABLE session_prompts (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  item_id    TEXT REFERENCES items(id) ON DELETE SET NULL,
  input      TEXT NOT NULL CHECK (json_valid(input))
);
CREATE INDEX session_prompts_session ON session_prompts(session_id, id);

INSERT INTO session_prompts (session_id, item_id, input)
SELECT session_id, id, json_object(
  'text', json_extract(data, '$.text'),
  'origin', coalesce(json_extract(data, '$.origin'), 'user')
)
FROM items
WHERE kind = 'user_message' AND json_extract(data, '$.queued') = 1
ORDER BY session_id, seq;
