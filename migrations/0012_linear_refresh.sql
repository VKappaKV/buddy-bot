ALTER TABLE integration_connections ADD COLUMN refresh_started_at INTEGER;
ALTER TABLE integration_connections ADD COLUMN refresh_lease_token TEXT;
ALTER TABLE integration_connections ADD COLUMN refresh_lease_expires_at INTEGER;
