-- Configuration, rules and limits (docs/ARCHITECTURE.md, section 19).
--
-- project_config: one row per project that has any configuration.
--   settings:        the database source (used while no approved project file exists):
--                    copyFiles, branchTemplate, defaultAgent, instructions, limits, rules.
--                    The setup and check commands stay in the projects row.
--   approved_hash:   sha256 of the .vataha/project.json the user last approved.
--   approved_file:   that file's content, used while a changed file waits for review.
--   dismissed_hash:  a version of the file the user dismissed; it stays ignored.
--   seen_hash:       the newest file version a review was announced for (announced once).
CREATE TABLE project_config (
  project_id     TEXT PRIMARY KEY REFERENCES projects (id) ON DELETE CASCADE,
  settings       TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(settings)),
  approved_hash  TEXT,
  approved_file  TEXT CHECK (approved_file IS NULL OR json_valid(approved_file)),
  dismissed_hash TEXT,
  seen_hash      TEXT,
  updated_at     INTEGER NOT NULL
);

-- Extra engine arguments and environment variables per agent. Variable values are secrets:
-- stored here, passed to the engine at launch, never returned by the API.
CREATE TABLE agent_launch (
  agent_id TEXT PRIMARY KEY REFERENCES agents (id) ON DELETE CASCADE,
  args     TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(args)),
  env      TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(env))
);

-- The agents that get a connection: a JSON array of agent ids; NULL is every agent.
ALTER TABLE connections ADD COLUMN agent_ids TEXT CHECK (agent_ids IS NULL OR json_valid(agent_ids));

-- slot_requested_at: set while a started task waits in To do for a free slot (first come,
--                    first served, also across restarts).
-- budget_offset:     tokens an override set aside; the budget counts usage above it.
ALTER TABLE tasks ADD COLUMN slot_requested_at INTEGER;
ALTER TABLE tasks ADD COLUMN budget_offset INTEGER NOT NULL DEFAULT 0;
CREATE INDEX tasks_slot_queue ON tasks (project_id, slot_requested_at) WHERE slot_requested_at IS NOT NULL;
