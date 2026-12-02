CREATE TABLE IF NOT EXISTS integration_resource_selections (
  owner_id TEXT NOT NULL,
  provider TEXT NOT NULL CHECK (provider IN ('github', 'linear')),
  kind TEXT NOT NULL CHECK (kind IN ('repository', 'team', 'project')),
  remote_id TEXT NOT NULL,
  selection_generation INTEGER NOT NULL CHECK (selection_generation >= 1),
  parent_id TEXT,
  label TEXT NOT NULL,
  selected_at INTEGER NOT NULL,
  removed_at INTEGER,
  PRIMARY KEY (owner_id, provider, kind, remote_id)
);

CREATE INDEX IF NOT EXISTS integration_resource_selections_owner_generation
  ON integration_resource_selections (owner_id, provider, selection_generation, removed_at, kind, label);

CREATE TABLE IF NOT EXISTS integration_command_receipts (
  owner_id TEXT NOT NULL,
  command_id TEXT NOT NULL,
  provider TEXT NOT NULL CHECK (provider IN ('github', 'linear')),
  action TEXT NOT NULL CHECK (action IN ('select', 'remove', 'disconnect')),
  created_at INTEGER NOT NULL,
  PRIMARY KEY (owner_id, command_id)
);
