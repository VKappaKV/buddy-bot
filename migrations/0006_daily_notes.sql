CREATE TABLE IF NOT EXISTS daily_note_days (
  owner_id TEXT NOT NULL,
  local_day TEXT NOT NULL,
  input_version INTEGER NOT NULL DEFAULT 1 CHECK (input_version > 0),
  final_version INTEGER NOT NULL DEFAULT 0 CHECK (final_version >= 0 AND final_version <= input_version),
  overflow_version INTEGER,
  lease_token TEXT,
  lease_expires_at INTEGER,
  PRIMARY KEY (owner_id, local_day)
);

CREATE INDEX IF NOT EXISTS daily_note_days_pending
  ON daily_note_days (owner_id, local_day) WHERE input_version > final_version;

CREATE TABLE IF NOT EXISTS daily_note_revisions (
  owner_id TEXT NOT NULL,
  local_day TEXT NOT NULL,
  input_version INTEGER NOT NULL CHECK (input_version > 0),
  finalized_at INTEGER NOT NULL,
  source_snapshot_json TEXT NOT NULL,
  considerations_json TEXT NOT NULL,
  PRIMARY KEY (owner_id, local_day, input_version),
  FOREIGN KEY (owner_id, local_day) REFERENCES daily_note_days (owner_id, local_day)
);

CREATE INDEX IF NOT EXISTS daily_note_revisions_latest
  ON daily_note_revisions (owner_id, local_day, input_version DESC);

INSERT OR IGNORE INTO daily_note_days (owner_id, local_day, input_version, final_version)
SELECT owner, local_day, 1, 0
FROM diary
WHERE channel='telegram'
  AND sent_at IS NOT NULL
  AND local_day GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'
  AND date(local_day, '+0 days') = local_day
GROUP BY owner, local_day;
