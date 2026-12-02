CREATE TABLE IF NOT EXISTS integration_launch_tokens (
  token_hash TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  provider TEXT NOT NULL CHECK (provider IN ('github', 'linear')),
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  consumed_at INTEGER,
  CHECK (expires_at > created_at)
);

CREATE INDEX IF NOT EXISTS integration_launch_tokens_owner_expiry
  ON integration_launch_tokens (owner_id, expires_at);
