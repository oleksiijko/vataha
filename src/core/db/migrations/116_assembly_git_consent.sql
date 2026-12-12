-- Live git display data has its own event and must not invalidate consent.
-- Keep task lifecycle revisions for all other writes, including direct SQL writers.
DROP TRIGGER tasks_revision;
CREATE TRIGGER tasks_revision AFTER UPDATE OF
  id, kind, parent_task_id, project_id, agent_id, title,
  prompt, status, attention, activity, checks, position,
  isolation, base_ref, base_sha, branch, worktree_path, room_id,
  flow_block_id, created_at, updated_at, archived_at, access, setup_done,
  own_worktree, slot_requested_at, budget_offset, copied_files, last_output_item_seq,
  last_output_fingerprint, last_output_seq, last_seen_seq, read_revision, revision, refresh_launch,
  activity_at ON tasks
WHEN NEW.revision = OLD.revision AND NEW.read_revision = OLD.read_revision
BEGIN
  UPDATE tasks SET revision = OLD.revision + 1 WHERE id = NEW.id;
END;

-- Version the assembly's state, not the card/part display or revision bookkeeping.
DROP TRIGGER assembly_task_changed;
CREATE TRIGGER assembly_task_changed AFTER UPDATE ON tasks
WHEN NEW.kind IS NOT OLD.kind
  OR NEW.parent_task_id IS NOT OLD.parent_task_id
  OR NEW.project_id IS NOT OLD.project_id
  OR NEW.agent_id IS NOT OLD.agent_id
  OR NEW.title IS NOT OLD.title
  OR NEW.prompt IS NOT OLD.prompt
  OR NEW.status IS NOT OLD.status
  OR NEW.attention IS NOT OLD.attention
  OR NEW.checks IS NOT OLD.checks
  OR NEW.isolation IS NOT OLD.isolation
  OR NEW.base_ref IS NOT OLD.base_ref
  OR NEW.base_sha IS NOT OLD.base_sha
  OR NEW.branch IS NOT OLD.branch
  OR NEW.worktree_path IS NOT OLD.worktree_path
  OR NEW.room_id IS NOT OLD.room_id
  OR NEW.archived_at IS NOT OLD.archived_at
BEGIN
  UPDATE assemblies SET revision = revision + 1
  WHERE task_id IN (NEW.id, NEW.parent_task_id, OLD.parent_task_id);
END;

-- Publishing an unchanged snapshot only updates its display timestamp.
DROP TRIGGER assembly_row_changed;
CREATE TRIGGER assembly_row_changed AFTER UPDATE OF
  verified_tip, contract, contract_updated_at, paused, checks_mode, tip_check,
  removed_parts, merging, check_outputs, start_requested ON assemblies
WHEN NEW.revision = OLD.revision
BEGIN
  UPDATE assemblies SET revision = OLD.revision + 1 WHERE task_id = NEW.task_id;
END;
