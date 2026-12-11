ALTER TABLE project_config ADD COLUMN revision INTEGER NOT NULL DEFAULT 0 CHECK (revision >= 0);
UPDATE project_config SET revision = 1;
ALTER TABLE notes ADD COLUMN revision INTEGER NOT NULL DEFAULT 1 CHECK (revision >= 1);

-- Legacy project commands and setup proposals share the configuration revision too.
CREATE TRIGGER project_commands_revision AFTER UPDATE OF setup_command, check_command ON projects
WHEN NEW.setup_command IS NOT OLD.setup_command OR NEW.check_command IS NOT OLD.check_command
BEGIN
  INSERT INTO project_config (project_id, updated_at, revision) VALUES (NEW.id, 0, 1)
  ON CONFLICT (project_id) DO UPDATE SET revision = project_config.revision + 1;
END;

-- Deleting a source task clears the reference through its foreign key.
CREATE TRIGGER note_source_revision AFTER UPDATE OF source_task_id ON notes
WHEN NEW.source_task_id IS NOT OLD.source_task_id AND NEW.revision = OLD.revision
BEGIN
  UPDATE notes SET revision = revision + 1 WHERE id = NEW.id;
END;
