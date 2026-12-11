-- Keep queued user consent separate from landing progress and its revision triggers.
CREATE TABLE assembly_base_consents (
  landing_id INTEGER PRIMARY KEY REFERENCES landings(id) ON DELETE CASCADE,
  consent TEXT NOT NULL
);
