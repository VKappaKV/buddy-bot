CREATE INDEX IF NOT EXISTS tasks_completed_owner_created
  ON tasks (owner_id, created_at DESC, task_id) WHERE completed_at IS NOT NULL;
