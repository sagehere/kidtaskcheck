CREATE TABLE IF NOT EXISTS task_batches(
 parent_id TEXT NOT NULL, token TEXT NOT NULL, digest TEXT NOT NULL,
 PRIMARY KEY(parent_id, token)
);
