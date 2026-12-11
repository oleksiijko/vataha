CREATE TABLE engine_accounts (
  id TEXT PRIMARY KEY,
  engine_id TEXT NOT NULL,
  name TEXT NOT NULL COLLATE NOCASE,
  command TEXT,
  directory TEXT NOT NULL UNIQUE,
  UNIQUE (engine_id, name)
);

-- Config revisions are independent of the changing installation/login status.
CREATE TABLE engine_revisions (
  engine_id TEXT PRIMARY KEY,
  revision INTEGER NOT NULL DEFAULT 1 CHECK (revision >= 1)
);
