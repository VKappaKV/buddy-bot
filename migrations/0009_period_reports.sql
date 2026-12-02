CREATE TABLE IF NOT EXISTS period_report_revisions (
  owner_id TEXT NOT NULL,
  cadence TEXT NOT NULL CHECK (cadence IN ('week', 'month')),
  start_day TEXT NOT NULL,
  end_day_exclusive TEXT NOT NULL,
  source_key TEXT NOT NULL,
  generated_at INTEGER NOT NULL,
  body_json TEXT NOT NULL,
  references_json TEXT NOT NULL,
  PRIMARY KEY (owner_id, cadence, start_day, source_key),
  CHECK (end_day_exclusive > start_day)
);

CREATE INDEX IF NOT EXISTS period_report_revisions_latest
  ON period_report_revisions (owner_id, cadence, start_day, end_day_exclusive, generated_at DESC);
