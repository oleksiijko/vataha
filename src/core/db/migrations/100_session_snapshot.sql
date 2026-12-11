-- Keep the actual launch independently of mutable Agent defaults.
ALTER TABLE sessions ADD COLUMN launch_snapshot TEXT
  CHECK (launch_snapshot IS NULL OR json_valid(launch_snapshot));
ALTER TABLE tasks ADD COLUMN refresh_launch INTEGER NOT NULL DEFAULT 0;

-- Old sessions recorded these launch values, but not Agent identity or skills.
-- Never backfill historical settings from the current Agent.
UPDATE sessions SET launch_snapshot = json_object(
  'sessionId', id, 'agentId', agent_id, 'name', NULL, 'color', NULL,
  'engineId', engine_id, 'engineLabel', NULL, 'driver', driver,
  'model', model, 'engineMode', engine_mode, 'autonomy', autonomy,
  'instructions', CASE
    WHEN instr(preamble, char(10) || char(10) || 'Your standing instructions:' || char(10)) > 0
    THEN substr(preamble, instr(preamble, char(10) || char(10) || 'Your standing instructions:' || char(10)) + 30)
    ELSE NULL END,
  'skills', NULL
) WHERE kind = 'task' AND engine_id != '';
