CREATE TABLE IF NOT EXISTS diary_intents (
  owner_id TEXT NOT NULL,
  message_id TEXT NOT NULL,
  intent TEXT NOT NULL CHECK (intent IN ('save', 'today', 'clarify', 'tasks')),
  choice TEXT CHECK (choice IS NULL OR choice IN ('save', 'today')),
  text_payload TEXT,
  sent_at INTEGER,
  local_day TEXT,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  PRIMARY KEY (owner_id, message_id),
  CHECK (expires_at >= created_at),
  CHECK (text_payload IS NULL OR intent='clarify')
);

CREATE INDEX IF NOT EXISTS diary_intents_expiry ON diary_intents(expires_at, owner_id, message_id);
