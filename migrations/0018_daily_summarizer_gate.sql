CREATE TABLE daily_summarizer_gate (
  singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
  deadline INTEGER NOT NULL CHECK (deadline >= 0),
  lease_token TEXT
);
