CREATE INDEX IF NOT EXISTS tasks_open_owner_due_created
  ON tasks (owner_id, (due_date IS NULL), due_date, created_at DESC, task_id)
  WHERE completed_at IS NULL;
