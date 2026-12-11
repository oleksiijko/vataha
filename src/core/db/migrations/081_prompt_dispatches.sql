-- Input survives the queue-to-turn handoff. A legacy engine's send is uncertain until
-- its response is committed; recovery never silently repeats an uncertain dispatch.
ALTER TABLE session_prompts ADD COLUMN dispatch_id TEXT NOT NULL DEFAULT '';
UPDATE session_prompts SET dispatch_id = lower(hex(randomblob(6)));
CREATE UNIQUE INDEX session_prompts_dispatch ON session_prompts(dispatch_id);
ALTER TABLE session_prompts ADD COLUMN state TEXT NOT NULL DEFAULT 'queued'
  CHECK (state IN ('queued', 'prepared', 'sending'));
ALTER TABLE session_prompts ADD COLUMN held INTEGER NOT NULL DEFAULT 1 CHECK (held IN (0,1));
ALTER TABLE session_prompts ADD COLUMN turn_id TEXT REFERENCES turns(id) ON DELETE SET NULL;
ALTER TABLE session_prompts ADD COLUMN lead TEXT;
ALTER TABLE session_prompts ADD COLUMN texts TEXT CHECK (texts IS NULL OR json_valid(texts));
ALTER TABLE session_prompts ADD COLUMN question_id TEXT REFERENCES items(id) ON DELETE SET NULL;
