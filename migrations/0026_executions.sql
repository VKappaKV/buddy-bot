CREATE TABLE executions (
  id TEXT PRIMARY KEY NOT NULL,
  started_at INTEGER NOT NULL,
  payload TEXT NOT NULL CHECK (json_valid(payload))
);

CREATE INDEX executions_recent ON executions (started_at DESC, id DESC);
