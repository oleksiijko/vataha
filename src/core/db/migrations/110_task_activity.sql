-- Activity is distinct from edits, git metadata and room membership changes.
ALTER TABLE tasks ADD COLUMN activity_at INTEGER NOT NULL DEFAULT 0;
UPDATE tasks SET activity_at = updated_at;
