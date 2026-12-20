ALTER TABLE tasks ADD COLUMN existing_branch TEXT;
ALTER TABLE tasks ADD COLUMN issue_number INTEGER CHECK (issue_number > 0);
