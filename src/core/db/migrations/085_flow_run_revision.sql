ALTER TABLE flow_runs ADD COLUMN revision INTEGER NOT NULL DEFAULT 1 CHECK (revision > 0);

-- Deleting a saved flow changes its retained runs through ON DELETE SET NULL.
CREATE TRIGGER flow_run_source_removed AFTER UPDATE OF flow_id ON flow_runs
WHEN NEW.flow_id IS NOT OLD.flow_id
BEGIN
  UPDATE flow_runs SET revision = OLD.revision + 1 WHERE id = NEW.id;
END;
