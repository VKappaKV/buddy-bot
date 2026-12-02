CREATE TABLE integration_authorization_sessions (
  state_hash TEXT PRIMARY KEY,
  browser_hash TEXT NOT NULL,
  owner_id TEXT NOT NULL,
  provider TEXT NOT NULL CHECK (provider IN ('github', 'linear')),
  connection_revision INTEGER NOT NULL CHECK (connection_revision >= 0),
  expires_at INTEGER NOT NULL,
  consumed_at INTEGER
);

CREATE INDEX integration_authorization_expiry ON integration_authorization_sessions (expires_at);
