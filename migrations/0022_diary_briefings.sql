-- A unique receipt is the at-most-once boundary, including ambiguous Telegram sends.
CREATE TABLE IF NOT EXISTS diary_briefing_claims (
  owner_id TEXT NOT NULL,
  local_day TEXT NOT NULL CHECK (local_day GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  slot TEXT NOT NULL CHECK (slot IN ('morning', 'evening')),
  claimed_at TEXT NOT NULL,
  outcome TEXT NOT NULL CHECK (outcome IN ('sending', 'sent', 'unknown')),
  recorded_at TEXT,
  PRIMARY KEY (owner_id, local_day, slot)
);
