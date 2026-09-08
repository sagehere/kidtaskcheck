ALTER TABLE activity_archives ADD COLUMN earned_points INTEGER NOT NULL DEFAULT 0;
ALTER TABLE activity_archives ADD COLUMN history_complete INTEGER NOT NULL DEFAULT 0;
CREATE TABLE IF NOT EXISTS activity_archive_facts (
  event_type TEXT NOT NULL,
  event_id TEXT NOT NULL,
  parent_id TEXT NOT NULL REFERENCES users(id),
  child_id TEXT NOT NULL REFERENCES children(id),
  event_at TEXT NOT NULL,
  data_json TEXT NOT NULL,
  PRIMARY KEY(event_type,event_id)
);
CREATE INDEX IF NOT EXISTS idx_archive_facts_child ON activity_archive_facts(parent_id,child_id,event_type,event_at);
