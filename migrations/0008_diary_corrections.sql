CREATE TABLE IF NOT EXISTS diary_corrections (
  owner_id TEXT NOT NULL,
  command_id TEXT NOT NULL,
  source_message_id TEXT NOT NULL,
  local_day TEXT NOT NULL,
  old_text TEXT NOT NULL,
  new_text TEXT NOT NULL,
  corrected_at INTEGER NOT NULL,
  PRIMARY KEY (owner_id, command_id)
);

CREATE INDEX IF NOT EXISTS diary_corrections_source
  ON diary_corrections (owner_id, source_message_id, corrected_at);
