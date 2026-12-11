ALTER TABLE rooms ADD COLUMN revision INTEGER NOT NULL DEFAULT 1;

-- Triggers also cover internal writers and foreign-key cascades, inside their transaction.
CREATE TRIGGER room_fields_revision AFTER UPDATE OF name, paused, pause_reason, pause_kind, resumed_after ON rooms
WHEN OLD.name IS NOT NEW.name OR OLD.paused IS NOT NEW.paused
  OR OLD.pause_reason IS NOT NEW.pause_reason OR OLD.pause_kind IS NOT NEW.pause_kind
  OR OLD.resumed_after IS NOT NEW.resumed_after
BEGIN
  UPDATE rooms SET revision = revision + 1 WHERE id = NEW.id;
END;
CREATE TRIGGER room_member_added_revision AFTER INSERT ON room_members
BEGIN
  UPDATE rooms SET revision = revision + 1 WHERE id = NEW.room_id;
END;
CREATE TRIGGER room_member_removed_revision AFTER DELETE ON room_members
BEGIN
  UPDATE rooms SET revision = revision + 1 WHERE id = OLD.room_id;
END;
CREATE TRIGGER room_member_changed_revision AFTER UPDATE ON room_members
WHEN OLD.room_id IS NOT NEW.room_id OR OLD.task_id IS NOT NEW.task_id
  OR OLD.handle IS NOT NEW.handle OR OLD.joined_at IS NOT NEW.joined_at
  OR OLD.last_read_message_id IS NOT NEW.last_read_message_id
BEGIN
  UPDATE rooms SET revision = revision + 1 WHERE id IN (OLD.room_id, NEW.room_id);
END;
