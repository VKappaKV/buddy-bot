CREATE TABLE voice_deferred_jobs (
  owner_id TEXT NOT NULL,
  message_id TEXT NOT NULL,
  job_json TEXT,
  status TEXT NOT NULL CHECK (status IN ('pending', 'done', 'expired')),
  next_attempt_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  lease_token TEXT,
  lease_until INTEGER,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (owner_id, message_id),
  CHECK ((lease_token IS NULL) = (lease_until IS NULL))
);
CREATE INDEX voice_deferred_due ON voice_deferred_jobs (owner_id, status, next_attempt_at, expires_at);
CREATE INDEX voice_deferred_expiry ON voice_deferred_jobs (status, expires_at, owner_id, message_id);

CREATE TABLE voice_quota_waits (
  owner_id TEXT PRIMARY KEY,
  quota_until INTEGER NOT NULL
);
