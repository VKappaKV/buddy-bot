ALTER TABLE diary ADD COLUMN sent_at INTEGER;
ALTER TABLE diary ADD COLUMN local_day TEXT;

CREATE INDEX IF NOT EXISTS diary_telegram_day_cursor
  ON diary (channel, owner, local_day, sent_at, message_id);
