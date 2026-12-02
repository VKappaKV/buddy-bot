CREATE TABLE IF NOT EXISTS integration_connections (
  owner_id TEXT NOT NULL,
  provider TEXT NOT NULL CHECK (provider IN ('github', 'linear')),
  revision INTEGER NOT NULL CHECK (revision >= 1),
  selection_generation INTEGER NOT NULL DEFAULT 1 CHECK (selection_generation >= 1),
  account_id TEXT NOT NULL,
  account_name TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('connected', 'reauth', 'revoked')),
  credentials_ciphertext TEXT,
  credentials_iv TEXT,
  expires_at INTEGER,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (owner_id, provider),
  CHECK ((credentials_ciphertext IS NULL) = (credentials_iv IS NULL)),
  CHECK (status <> 'connected' OR credentials_ciphertext IS NOT NULL),
  CHECK (status = 'connected' OR credentials_ciphertext IS NULL)
);
