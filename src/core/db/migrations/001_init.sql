-- Initial schema (docs/ARCHITECTURE.md, section 4).
-- Timestamps are milliseconds since the Unix epoch; booleans are 0/1; JSON columns hold
-- shapes from src/shared/contracts.ts and are parsed with zod on read.
--
-- Migration number ranges, so parallel streams never collide:
--   001-009  foundation
--   010-019  engines and sessions
--   020-029  tasks and workspaces
--   030-039  rooms, mcp and connections
--   040-049  flows and setup assistant

CREATE TABLE projects (
  id            TEXT PRIMARY KEY,
  name          TEXT NOT NULL,
  path          TEXT NOT NULL UNIQUE,
  setup_command TEXT,
  check_command TEXT,
  created_at    INTEGER NOT NULL
);

CREATE TABLE agents (
  id           TEXT PRIMARY KEY,
  name         TEXT NOT NULL UNIQUE COLLATE NOCASE,
  engine_id    TEXT NOT NULL,
  model        TEXT,
  engine_mode  TEXT,
  autonomy     TEXT NOT NULL,
  instructions TEXT NOT NULL DEFAULT '',
  color        TEXT NOT NULL,
  created_at   INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL
);

CREATE TABLE rooms (
  id           TEXT PRIMARY KEY,
  name         TEXT NOT NULL,
  paused       INTEGER NOT NULL DEFAULT 0 CHECK (paused IN (0, 1)),
  pause_reason TEXT,
  created_at   INTEGER NOT NULL
);

-- A project with tasks cannot be deleted by accident: the tasks service removes them
-- (and their worktrees) first. Deleting an agent keeps its tasks' history.
CREATE TABLE tasks (
  id             TEXT PRIMARY KEY,
  kind           TEXT NOT NULL,
  parent_task_id TEXT REFERENCES tasks (id) ON DELETE CASCADE,
  project_id     TEXT NOT NULL REFERENCES projects (id),
  agent_id       TEXT REFERENCES agents (id) ON DELETE SET NULL,
  title          TEXT NOT NULL,
  prompt         TEXT NOT NULL,
  status         TEXT NOT NULL,
  attention      TEXT CHECK (attention IS NULL OR json_valid(attention)),
  activity       TEXT,
  checks         TEXT CHECK (checks IS NULL OR json_valid(checks)),
  position       REAL NOT NULL,
  isolation      TEXT NOT NULL,
  base_ref       TEXT,
  base_sha       TEXT,
  branch         TEXT,
  worktree_path  TEXT,
  room_id        TEXT REFERENCES rooms (id) ON DELETE SET NULL,
  flow_block_id  TEXT,
  created_at     INTEGER NOT NULL,
  updated_at     INTEGER NOT NULL,
  archived_at    INTEGER
);
CREATE INDEX tasks_project ON tasks (project_id);
CREATE INDEX tasks_agent ON tasks (agent_id);
CREATE INDEX tasks_parent ON tasks (parent_task_id);
CREATE INDEX tasks_room ON tasks (room_id);
CREATE INDEX tasks_board ON tasks (archived_at, status, position);

CREATE TABLE sessions (
  id                TEXT PRIMARY KEY,
  kind              TEXT NOT NULL,
  task_id           TEXT REFERENCES tasks (id) ON DELETE CASCADE,
  engine_id         TEXT NOT NULL,
  engine_session_id TEXT,
  cwd               TEXT NOT NULL,
  mcp_key           TEXT NOT NULL UNIQUE,
  created_at        INTEGER NOT NULL
);
CREATE INDEX sessions_task ON sessions (task_id, created_at);

CREATE TABLE turns (
  id          TEXT PRIMARY KEY,
  session_id  TEXT NOT NULL REFERENCES sessions (id) ON DELETE CASCADE,
  origin      TEXT NOT NULL,
  status      TEXT NOT NULL,
  stop_reason TEXT,
  wake_depth  INTEGER NOT NULL DEFAULT 0,
  usage       TEXT CHECK (usage IS NULL OR json_valid(usage)),
  started_at  INTEGER NOT NULL,
  ended_at    INTEGER
);
CREATE INDEX turns_session ON turns (session_id, started_at);
CREATE INDEX turns_status ON turns (status);

CREATE TABLE items (
  id         TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES sessions (id) ON DELETE CASCADE,
  turn_id    TEXT REFERENCES turns (id) ON DELETE CASCADE,
  seq        INTEGER NOT NULL,
  kind       TEXT NOT NULL,
  data       TEXT NOT NULL CHECK (json_valid(data)),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE (session_id, seq)
);
CREATE INDEX items_turn ON items (turn_id);

CREATE TABLE room_members (
  room_id              TEXT NOT NULL REFERENCES rooms (id) ON DELETE CASCADE,
  task_id              TEXT NOT NULL REFERENCES tasks (id) ON DELETE CASCADE,
  handle               TEXT NOT NULL COLLATE NOCASE,
  joined_at            INTEGER NOT NULL,
  last_read_message_id INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (room_id, task_id),
  UNIQUE (room_id, handle)
);
CREATE INDEX room_members_task ON room_members (task_id);

CREATE TABLE room_messages (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  room_id        TEXT NOT NULL REFERENCES rooms (id) ON DELETE CASCADE,
  sender         TEXT NOT NULL,
  sender_task_id TEXT REFERENCES tasks (id) ON DELETE SET NULL,
  text           TEXT NOT NULL,
  mentions       TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(mentions)),
  depth          INTEGER NOT NULL DEFAULT 0,
  created_at     INTEGER NOT NULL
);
CREATE INDEX room_messages_room ON room_messages (room_id, id);

CREATE TABLE flows (
  id         TEXT PRIMARY KEY,
  name       TEXT NOT NULL UNIQUE COLLATE NOCASE,
  graph      TEXT NOT NULL CHECK (json_valid(graph)),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE flow_runs (
  id         TEXT PRIMARY KEY,
  flow_id    TEXT REFERENCES flows (id) ON DELETE SET NULL,
  task_id    TEXT NOT NULL REFERENCES tasks (id) ON DELETE CASCADE,
  snapshot   TEXT NOT NULL CHECK (json_valid(snapshot)),
  state      TEXT NOT NULL CHECK (json_valid(state)),
  status     TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX flow_runs_task ON flow_runs (task_id);
CREATE INDEX flow_runs_flow ON flow_runs (flow_id);

CREATE TABLE flow_events (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  flow_run_id TEXT NOT NULL REFERENCES flow_runs (id) ON DELETE CASCADE,
  kind        TEXT NOT NULL,
  data        TEXT NOT NULL CHECK (json_valid(data)),
  created_at  INTEGER NOT NULL
);
CREATE INDEX flow_events_run ON flow_events (flow_run_id, id);

CREATE TABLE connections (
  id         TEXT PRIMARY KEY,
  name       TEXT NOT NULL UNIQUE COLLATE NOCASE,
  transport  TEXT NOT NULL,
  config     TEXT NOT NULL CHECK (json_valid(config)),
  enabled    INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
  created_at INTEGER NOT NULL
);

CREATE TABLE settings (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL CHECK (json_valid(value))
);
