CREATE TABLE IF NOT EXISTS reminder_settings (
  owner_id TEXT PRIMARY KEY NOT NULL,
  version INTEGER NOT NULL CHECK (version > 0),
  settings_json TEXT NOT NULL CHECK (json_valid(settings_json))
);

-- Command receipts outlive the current settings version so old commands replay
-- consistently even after later settings changes.
CREATE TABLE IF NOT EXISTS reminder_mutations (
  owner_id TEXT NOT NULL,
  command_id TEXT NOT NULL,
  result_version INTEGER NOT NULL CHECK (result_version > 0),
  PRIMARY KEY (owner_id, command_id)
);

-- A claim is the durable at-most-once dispatch boundary. Unknown outcomes stay
-- claimed and therefore cannot be retried accidentally.
CREATE TABLE IF NOT EXISTS reminder_claims (
  owner_id TEXT NOT NULL,
  occurrence_id TEXT NOT NULL,
  generation INTEGER NOT NULL CHECK (generation > 0),
  occurrence_json TEXT NOT NULL CHECK (json_valid(occurrence_json)),
  claimed_at TEXT NOT NULL,
  outcome TEXT CHECK (outcome IN ('sent', 'unknown')),
  recorded_at TEXT,
  PRIMARY KEY (owner_id, occurrence_id, generation)
);

CREATE INDEX IF NOT EXISTS reminder_claims_owner_sent
  ON reminder_claims (owner_id, outcome, recorded_at DESC);
