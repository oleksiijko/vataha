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
