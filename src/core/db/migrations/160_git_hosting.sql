-- Tombstones retain revisions after forgetting a credential, preventing stale recreation.
CREATE TABLE git_hosting (
  host TEXT PRIMARY KEY,
  data TEXT NOT NULL
);
