ALTER TABLE tasks ADD COLUMN revision INTEGER NOT NULL DEFAULT 0;

-- Read receipts have their own clock and never invalidate a lifecycle decision.
CREATE TRIGGER tasks_revision AFTER UPDATE ON tasks
WHEN NEW.revision = OLD.revision AND NEW.read_revision = OLD.read_revision
BEGIN
  UPDATE tasks SET revision = OLD.revision + 1 WHERE id = NEW.id;
END;
