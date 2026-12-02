CREATE TABLE integration_browser_handoffs (
  handoff_hash TEXT PRIMARY KEY,
  confirmation_hash TEXT NOT NULL,
  owner_id TEXT NOT NULL,
  provider TEXT NOT NULL CHECK (provider IN ('github', 'linear')),
  connection_revision INTEGER NOT NULL CHECK (connection_revision >= 0),
  expires_at INTEGER NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 5),
  consumed_at INTEGER
);

CREATE INDEX integration_browser_handoffs_expiry ON integration_browser_handoffs (expires_at);
