-- A base update can crash during its merge just like a part sync. Outputs of checks in the
-- integration folder need the same cleanliness exception as a part's check outputs.
ALTER TABLE assemblies ADD COLUMN merging TEXT;
ALTER TABLE assemblies ADD COLUMN check_outputs TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(check_outputs));
ALTER TABLE assemblies ADD COLUMN start_requested INTEGER NOT NULL DEFAULT 0 CHECK (start_requested IN (0, 1));

-- The candidate is recorded before CAS. Its check result and unfinished post-CAS work must
-- survive a crash independently of the public landing status.
ALTER TABLE landings ADD COLUMN check_status TEXT CHECK (check_status IN ('passed', 'none'));
ALTER TABLE landings ADD COLUMN finalized_at INTEGER;
ALTER TABLE landings ADD COLUMN base_sha TEXT;
