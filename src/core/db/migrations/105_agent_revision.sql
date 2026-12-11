ALTER TABLE agents ADD COLUMN revision INTEGER NOT NULL DEFAULT 0 CHECK (revision >= 0);

-- Every agent writer, including direct internal updates, advances the consent baseline.
CREATE TRIGGER agent_revision AFTER UPDATE ON agents
WHEN NEW.revision = OLD.revision
BEGIN
  UPDATE agents SET revision = OLD.revision + 1 WHERE id = NEW.id;
END;
