CREATE TABLE IF NOT EXISTS task_help (
  id TEXT PRIMARY KEY, parent_id TEXT NOT NULL, child_id TEXT NOT NULL, task_id TEXT NOT NULL,
  reason TEXT NOT NULL, created_at TEXT NOT NULL, acknowledged_at TEXT,
  UNIQUE(parent_id,child_id,task_id)
);
CREATE TABLE IF NOT EXISTS family_goals (
  parent_id TEXT PRIMARY KEY, task_id TEXT NOT NULL, days INTEGER NOT NULL CHECK(days BETWEEN 1 AND 7)
);
CREATE TABLE IF NOT EXISTS submission_requests (
  parent_id TEXT NOT NULL, child_id TEXT NOT NULL, token TEXT NOT NULL, task_id TEXT NOT NULL,
  PRIMARY KEY(parent_id,child_id,token)
);
