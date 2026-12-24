CREATE TABLE IF NOT EXISTS delivery_keys(id INTEGER PRIMARY KEY, private_key TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS delivery_targets(
 id TEXT PRIMARY KEY, parent_id TEXT NOT NULL, owner TEXT NOT NULL, kind TEXT NOT NULL,
 session_hash TEXT, destination TEXT NOT NULL, token_hash TEXT UNIQUE, secret TEXT,
 settings TEXT NOT NULL, state TEXT NOT NULL DEFAULT '{}', lease TEXT, until_ms INTEGER DEFAULT 0,
 last_result TEXT, updated TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS push_device ON delivery_targets(destination) WHERE kind='push';
CREATE INDEX IF NOT EXISTS targets_family ON delivery_targets(parent_id,owner);
