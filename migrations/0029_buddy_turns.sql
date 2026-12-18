CREATE TABLE buddy_turns (
  owner_id TEXT NOT NULL,
  message_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('save', 'today', 'clarify', 'done', 'chat', 'pending', 'memory')),
  excerpt TEXT,
  answer TEXT,
  created_at INTEGER NOT NULL,
  expires_at INTEGER,
  PRIMARY KEY (owner_id, message_id),
  CHECK ((kind IN ('pending', 'chat')) = (expires_at IS NOT NULL)),
  CHECK ((kind IN ('pending', 'memory', 'chat')) = (excerpt IS NOT NULL)),
  CHECK ((kind = 'chat') = (answer IS NOT NULL)),
  CHECK (length(excerpt) <= CASE WHEN kind = 'chat' THEN 1000 ELSE 180 END),
  CHECK (length(answer) <= 1500)
);

CREATE INDEX buddy_turns_context ON buddy_turns(owner_id, kind, created_at DESC);
CREATE INDEX buddy_turns_expiry ON buddy_turns(expires_at) WHERE expires_at IS NOT NULL;
CREATE UNIQUE INDEX buddy_memory_once ON buddy_turns(owner_id, excerpt) WHERE kind = 'memory';
