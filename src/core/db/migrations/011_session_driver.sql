-- The driver (ACP or command line) a session was created with. A session always opens with it,
-- since one driver cannot continue the other's engine session; a driver change in Settings
-- applies to new sessions. NULL for a session created before this column: its next open
-- records the driver in use then.
ALTER TABLE sessions ADD COLUMN driver TEXT;
