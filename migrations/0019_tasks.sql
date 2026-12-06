CREATE TABLE IF NOT EXISTS tasks (
  owner_id TEXT NOT NULL,
  task_id TEXT NOT NULL,
  title TEXT NOT NULL CHECK (length(trim(title)) > 0),
  due_date TEXT CHECK (due_date IS NULL OR (length(due_date) = 10 AND due_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]')),
  area TEXT,
  created_at TEXT NOT NULL,
  completed_at TEXT,
  create_command_id TEXT NOT NULL,
  completion_command_id TEXT,
  PRIMARY KEY (owner_id, task_id),
  UNIQUE (owner_id, create_command_id),
  UNIQUE (owner_id, completion_command_id),
  CHECK (completion_command_id IS NULL OR completed_at IS NOT NULL),
  CHECK (area IS NULL OR length(trim(area)) > 0)
);

CREATE INDEX IF NOT EXISTS tasks_owner_status_created
  ON tasks (owner_id, completed_at, created_at DESC, task_id);
