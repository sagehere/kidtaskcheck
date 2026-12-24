CREATE TABLE IF NOT EXISTS rotations(
 parent_id TEXT NOT NULL,task_id TEXT NOT NULL,start_key TEXT NOT NULL,stop_key TEXT,
 period TEXT NOT NULL,members TEXT NOT NULL,weekdays TEXT NOT NULL,exceptions TEXT NOT NULL DEFAULT '{}',
 PRIMARY KEY(parent_id,task_id,start_key)
);
