ALTER TABLE integration_resource_selections ADD COLUMN selection_revision INTEGER NOT NULL DEFAULT 1;

CREATE TABLE IF NOT EXISTS integration_evidence_progress (
  owner_id TEXT NOT NULL,
  provider TEXT NOT NULL CHECK (provider IN ('github', 'linear')),
  kind TEXT NOT NULL CHECK (kind IN ('repository', 'team', 'project')),
  remote_id TEXT NOT NULL,
  account_id TEXT NOT NULL,
  selection_generation INTEGER NOT NULL,
  selection_revision INTEGER NOT NULL,
  version INTEGER NOT NULL CHECK (version >= 1),
  watermark INTEGER,
  window_from INTEGER,
  window_through INTEGER,
  cursor TEXT,
  attempted_at INTEGER,
  failure TEXT CHECK (failure IN ('unavailable', 'reauth')),
  PRIMARY KEY (owner_id, provider, kind, remote_id)
);

CREATE TABLE IF NOT EXISTS integration_evidence_events (
  owner_id TEXT NOT NULL,
  provider TEXT NOT NULL CHECK (provider IN ('github', 'linear')),
  selection_generation INTEGER NOT NULL,
  event_id TEXT NOT NULL,
  occurred_at INTEGER NOT NULL,
  actor_id TEXT,
  action TEXT NOT NULL,
  object_id TEXT NOT NULL,
  object_label TEXT NOT NULL,
  url TEXT,
  PRIMARY KEY (owner_id, provider, selection_generation, event_id)
);

CREATE INDEX IF NOT EXISTS integration_evidence_events_owner_time
  ON integration_evidence_events (owner_id, occurred_at DESC, event_id);

CREATE TABLE IF NOT EXISTS integration_evidence_event_sources (
  owner_id TEXT NOT NULL,
  provider TEXT NOT NULL,
  selection_generation INTEGER NOT NULL,
  event_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  remote_id TEXT NOT NULL,
  PRIMARY KEY (owner_id, provider, selection_generation, event_id, kind, remote_id),
  FOREIGN KEY (owner_id, provider, selection_generation, event_id)
    REFERENCES integration_evidence_events(owner_id, provider, selection_generation, event_id)
);

CREATE INDEX IF NOT EXISTS integration_evidence_sources_selection
  ON integration_evidence_event_sources (owner_id, provider, kind, remote_id, event_id);
