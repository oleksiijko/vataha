-- Assemblies (docs/ARCHITECTURE.md, section 22): parallel parts of one change, each a task in
-- a worktree of its own, whose work Vataha lands continuously in one integration branch that
-- only ever points at a verified commit.
--
-- The assembly card is a task of kind 'assembly'. Its task row holds the integration branch
-- (branch), Vataha's integration folder (worktree_path), the base branch (base_ref) and the
-- base commit integrated last (base_sha). Its parts are tasks whose parent_task_id is the card.

-- verified_tip:        the commit the integration branch points at.
-- contract:            plain text every part's agent gets; the user edits it.
-- contract_updated_at: when it last changed; a part whose session saw an older one gets a line.
-- paused:              landings wait and syncs stop; the parts keep working.
-- checks_mode:         'combined' runs the check before every advance; 'none' does not.
-- tip_check:           the check of the verified tip (tipCheckSchema).
-- removed_parts:       { task id: title } of deleted parts, so their dependents can name them.
-- updated_at:          stamped by every change the assembly service broadcasts.
CREATE TABLE assemblies (
  task_id             TEXT PRIMARY KEY REFERENCES tasks (id) ON DELETE CASCADE,
  verified_tip        TEXT NOT NULL,
  contract            TEXT NOT NULL,
  contract_updated_at INTEGER NOT NULL,
  paused              INTEGER NOT NULL DEFAULT 0 CHECK (paused IN (0, 1)),
  checks_mode         TEXT NOT NULL CHECK (checks_mode IN ('combined', 'none')),
  tip_check           TEXT NOT NULL CHECK (json_valid(tip_check)),
  removed_parts       TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(removed_parts)),
  updated_at          INTEGER NOT NULL
);

-- A part's integration state; the part is the task, its assembly the task's parent.
-- depends_on:        JSON ids of parts of the same assembly that must land before it starts.
-- landed_sha:        its HEAD at its last landing.
-- last_synced_tip:   the verified tip it last merged into its branch.
-- check_outputs:     JSON paths its check runs left untracked: never committed, never dirty.
-- excluded:          it lands no more; what it landed stays.
-- attempts:          counted landing failures in a row.
-- pending_commits:   commits on its branch the verified tip lacks, merges left out, as last read.
-- commit_asked:      its agent was asked, once, to commit work it left uncommitted.
-- merging:           the tip a merge Vataha started in its worktree is merging, written before
--                    the merge and cleared after it; at start-up only a merge of it is aborted.
-- approved_merges:   JSON shas of merge commits whose conflict resolution the user approved.
-- next_prompt_lines: JSON lines that go first in its next prompt and wake no one.
-- contract_seen_at:  the contract_updated_at its session last got; NULL before it started.
CREATE TABLE assembly_parts (
  task_id           TEXT PRIMARY KEY REFERENCES tasks (id) ON DELETE CASCADE,
  depends_on        TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(depends_on)),
  landed_sha        TEXT,
  last_synced_tip   TEXT,
  check_outputs     TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(check_outputs)),
  excluded          INTEGER NOT NULL DEFAULT 0 CHECK (excluded IN (0, 1)),
  attempts          INTEGER NOT NULL DEFAULT 0,
  pending_commits   INTEGER NOT NULL DEFAULT 0,
  commit_asked      INTEGER NOT NULL DEFAULT 0 CHECK (commit_asked IN (0, 1)),
  merging           TEXT,
  approved_merges   TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(approved_merges)),
  next_prompt_lines TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(next_prompt_lines)),
  contract_seen_at  INTEGER
);

-- The landing log, which is also the queue: one landing at a time per assembly, in id order.
-- kind 'base' is an "Update from <base>"; it has no part. part_title outlives a deleted part.
CREATE TABLE landings (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  assembly_id    TEXT NOT NULL REFERENCES tasks (id) ON DELETE CASCADE,
  kind           TEXT NOT NULL CHECK (kind IN ('part', 'base')),
  part_id        TEXT REFERENCES tasks (id) ON DELETE SET NULL,
  part_title     TEXT NOT NULL,
  status         TEXT NOT NULL CHECK (status IN ('queued', 'running', 'landed', 'conflict',
                   'checks_failed', 'held_resolution', 'refused', 'interrupted', 'skipped')),
  counted        INTEGER NOT NULL DEFAULT 0 CHECK (counted IN (0, 1)),
  tip_before     TEXT,
  tip_after      TEXT,
  part_head      TEXT,
  files          TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(files)),
  conflict_files TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(conflict_files)),
  dropped_lines  TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(dropped_lines)),
  check_tail     TEXT,
  detail         TEXT,
  created_at     INTEGER NOT NULL,
  started_at     INTEGER,
  ended_at       INTEGER
);
CREATE INDEX landings_assembly ON landings (assembly_id, id);
CREATE INDEX landings_part ON landings (part_id, id);
CREATE INDEX landings_open ON landings (assembly_id, id) WHERE status IN ('queued', 'running');

-- Two parts of one assembly changed the same file: warned once per pair and file.
CREATE TABLE assembly_overlaps (
  assembly_id TEXT NOT NULL REFERENCES tasks (id) ON DELETE CASCADE,
  part_a      TEXT NOT NULL REFERENCES tasks (id) ON DELETE CASCADE,
  part_b      TEXT NOT NULL REFERENCES tasks (id) ON DELETE CASCADE,
  path        TEXT NOT NULL,
  created_at  INTEGER NOT NULL,
  PRIMARY KEY (assembly_id, part_a, part_b, path),
  CHECK (part_a < part_b)
);
