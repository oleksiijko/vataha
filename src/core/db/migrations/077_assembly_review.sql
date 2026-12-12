-- Review metadata carried by every assembly and landing snapshot. Writers increment revision
-- in the same transaction as each change; timestamps remain display information only.
ALTER TABLE assemblies ADD COLUMN revision INTEGER NOT NULL DEFAULT 0 CHECK (revision >= 0);
ALTER TABLE landings ADD COLUMN revision INTEGER NOT NULL DEFAULT 0 CHECK (revision >= 0);
ALTER TABLE landings ADD COLUMN refusal_reason TEXT CHECK (refusal_reason IN (
  'branch_drift', 'rewritten_history', 'dirty', 'operation_in_progress', 'conflict_markers', 'other'
));
ALTER TABLE landings ADD COLUMN dropped_lines_truncated INTEGER NOT NULL DEFAULT 0
  CHECK (dropped_lines_truncated IN (0, 1));
ALTER TABLE landings ADD COLUMN dropped_lines_omitted INTEGER NOT NULL DEFAULT 0
  CHECK (dropped_lines_omitted >= 0);

UPDATE landings SET refusal_reason = 'other' WHERE status = 'refused';

-- Derived snapshots must advance even for FK actions and task changes outside the worker.
CREATE TRIGGER assembly_row_changed AFTER UPDATE ON assemblies
WHEN NEW.revision = OLD.revision
BEGIN
  UPDATE assemblies SET revision = OLD.revision + 1 WHERE task_id = NEW.task_id;
END;
CREATE TRIGGER assembly_task_changed AFTER UPDATE ON tasks
BEGIN
  UPDATE assemblies SET revision = revision + 1
  WHERE task_id IN (NEW.id, NEW.parent_task_id, OLD.parent_task_id);
END;
CREATE TRIGGER assembly_task_removed AFTER DELETE ON tasks
BEGIN
  UPDATE assemblies SET revision = revision + 1 WHERE task_id = OLD.parent_task_id;
END;
CREATE TRIGGER landing_row_changed AFTER UPDATE ON landings
WHEN NEW.revision = OLD.revision
BEGIN
  UPDATE landings SET revision = OLD.revision + 1 WHERE id = NEW.id;
END;
CREATE TRIGGER assembly_parts_insert_revision AFTER INSERT ON assembly_parts
BEGIN
  UPDATE assemblies SET revision = revision + 1 WHERE task_id = (SELECT parent_task_id FROM tasks WHERE id = NEW.task_id);
END;
CREATE TRIGGER assembly_parts_update_revision AFTER UPDATE ON assembly_parts
BEGIN
  UPDATE assemblies SET revision = revision + 1 WHERE task_id = (SELECT parent_task_id FROM tasks WHERE id = NEW.task_id);
END;
CREATE TRIGGER assembly_parts_delete_revision AFTER DELETE ON assembly_parts
BEGIN
  UPDATE assemblies SET revision = revision + 1 WHERE task_id = (SELECT parent_task_id FROM tasks WHERE id = OLD.task_id);
END;
CREATE TRIGGER landings_insert_revision AFTER INSERT ON landings
BEGIN
  UPDATE assemblies SET revision = revision + 1 WHERE task_id = NEW.assembly_id;
END;
CREATE TRIGGER landings_update_revision AFTER UPDATE ON landings
BEGIN
  UPDATE assemblies SET revision = revision + 1 WHERE task_id = NEW.assembly_id;
END;
CREATE TRIGGER landings_delete_revision AFTER DELETE ON landings
BEGIN
  UPDATE assemblies SET revision = revision + 1 WHERE task_id = OLD.assembly_id;
END;
CREATE TRIGGER assembly_overlaps_insert_revision AFTER INSERT ON assembly_overlaps
BEGIN
  UPDATE assemblies SET revision = revision + 1 WHERE task_id = NEW.assembly_id;
END;
CREATE TRIGGER assembly_overlaps_update_revision AFTER UPDATE ON assembly_overlaps
BEGIN
  UPDATE assemblies SET revision = revision + 1 WHERE task_id = NEW.assembly_id;
END;
CREATE TRIGGER assembly_overlaps_delete_revision AFTER DELETE ON assembly_overlaps
BEGIN
  UPDATE assemblies SET revision = revision + 1 WHERE task_id = OLD.assembly_id;
END;
