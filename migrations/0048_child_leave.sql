CREATE TABLE IF NOT EXISTS child_leave (
  parent_id TEXT NOT NULL REFERENCES users(id),
  child_id TEXT NOT NULL REFERENCES children(id),
  day TEXT NOT NULL,
  PRIMARY KEY(parent_id,child_id,day)
);
