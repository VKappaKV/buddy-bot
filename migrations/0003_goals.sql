CREATE TABLE IF NOT EXISTS goals (
  owner_id TEXT NOT NULL,
  goal_id TEXT NOT NULL,
  revision INTEGER NOT NULL CHECK (revision > 0),
  goal_json TEXT NOT NULL CHECK (json_valid(goal_json)),
  updated_at TEXT NOT NULL,
  create_command_id TEXT NOT NULL,
  PRIMARY KEY (owner_id, goal_id)
);

CREATE INDEX IF NOT EXISTS goals_owner_updated
  ON goals (owner_id, updated_at DESC, goal_id);

-- Receipts are retained independently from the current revision so old command
-- replays remain recognizable after subsequent goal changes.
CREATE TABLE IF NOT EXISTS goal_mutations (
  owner_id TEXT NOT NULL,
  goal_id TEXT NOT NULL,
  command_id TEXT NOT NULL,
  result_revision INTEGER NOT NULL CHECK (result_revision > 0),
  PRIMARY KEY (owner_id, goal_id, command_id),
  FOREIGN KEY (owner_id, goal_id) REFERENCES goals (owner_id, goal_id)
);
