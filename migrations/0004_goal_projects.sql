CREATE TABLE IF NOT EXISTS goal_projects (
  owner_id TEXT NOT NULL,
  project_id TEXT NOT NULL,
  label TEXT NOT NULL,
  label_key TEXT NOT NULL,
  created_at TEXT NOT NULL,
  create_command_id TEXT NOT NULL,
  PRIMARY KEY (owner_id, project_id),
  UNIQUE (owner_id, create_command_id)
);

CREATE INDEX IF NOT EXISTS goal_projects_owner_label
  ON goal_projects (owner_id, label_key, project_id);

CREATE TABLE IF NOT EXISTS goal_evidence (
  owner_id TEXT NOT NULL,
  evidence_id TEXT NOT NULL,
  goal_id TEXT NOT NULL,
  reference TEXT NOT NULL,
  note TEXT NOT NULL,
  attached_at TEXT NOT NULL,
  command_id TEXT NOT NULL,
  PRIMARY KEY (owner_id, evidence_id),
  UNIQUE (owner_id, command_id),
  FOREIGN KEY (owner_id, goal_id) REFERENCES goals (owner_id, goal_id)
);

CREATE INDEX IF NOT EXISTS goal_evidence_owner_goal
  ON goal_evidence (owner_id, goal_id, attached_at DESC);
