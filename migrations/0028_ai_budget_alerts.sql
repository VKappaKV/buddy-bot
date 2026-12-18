ALTER TABLE ai_budget ADD COLUMN warned_day TEXT NOT NULL DEFAULT '';
ALTER TABLE ai_budget ADD COLUMN pending_warning INTEGER;
ALTER TABLE ai_budget ADD COLUMN pending_stop TEXT
  CHECK (pending_stop IN ('daily-limit', 'monthly-limit', 'provider-credit'));
