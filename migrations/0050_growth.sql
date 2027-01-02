CREATE TABLE IF NOT EXISTS growth_profiles (
 parent_id TEXT NOT NULL, child_id TEXT NOT NULL, state TEXT NOT NULL,
 PRIMARY KEY(parent_id,child_id)
);
CREATE TABLE IF NOT EXISTS growth_events (
 parent_id TEXT NOT NULL, child_id TEXT NOT NULL, event TEXT NOT NULL, day TEXT NOT NULL,
 pet TEXT NOT NULL, xp INTEGER NOT NULL, coins INTEGER NOT NULL, bond INTEGER NOT NULL,
 label TEXT NOT NULL, created TEXT NOT NULL, PRIMARY KEY(parent_id,child_id,event)
);
CREATE INDEX IF NOT EXISTS growth_history ON growth_events(parent_id,child_id,day);
CREATE TABLE IF NOT EXISTS growth_submissions (
 parent_id TEXT NOT NULL, child_id TEXT NOT NULL, submission TEXT PRIMARY KEY,
 day TEXT NOT NULL, received TEXT NOT NULL, detail TEXT NOT NULL, makeup INTEGER NOT NULL, pet TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS growth_queries (
 parent_id TEXT NOT NULL, child_id TEXT NOT NULL, submission TEXT PRIMARY KEY,
 question TEXT NOT NULL, answer TEXT NOT NULL DEFAULT ''
);
