ALTER TABLE tasks ADD COLUMN last_output_item_seq INTEGER NOT NULL DEFAULT 0;
ALTER TABLE tasks ADD COLUMN last_output_fingerprint TEXT NOT NULL DEFAULT '';
ALTER TABLE tasks ADD COLUMN last_output_seq INTEGER NOT NULL DEFAULT 0;
ALTER TABLE tasks ADD COLUMN last_seen_seq INTEGER NOT NULL DEFAULT 0;
ALTER TABLE tasks ADD COLUMN read_revision INTEGER NOT NULL DEFAULT 0;

-- Existing conversations start caught up. New messages alone advance the watermark.
UPDATE tasks SET last_output_seq = COALESCE((
  SELECT MAX(i.seq) FROM items i JOIN sessions s ON s.id = i.session_id
  WHERE s.task_id = tasks.id AND i.kind = 'agent_message'
), 0);
UPDATE tasks SET last_seen_seq = last_output_seq, last_output_item_seq = last_output_seq;
