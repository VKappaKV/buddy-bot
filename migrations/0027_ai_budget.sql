CREATE TABLE ai_budget (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  day TEXT NOT NULL DEFAULT '',
  month TEXT NOT NULL DEFAULT '',
  day_attempts INTEGER NOT NULL DEFAULT 0,
  month_attempts INTEGER NOT NULL DEFAULT 0,
  stopped TEXT CHECK (stopped IN ('manual', 'daily-limit', 'monthly-limit', 'provider-credit'))
);

INSERT INTO ai_budget (id) VALUES (1);
