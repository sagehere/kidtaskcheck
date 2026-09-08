CREATE TABLE IF NOT EXISTS ai_schedule_image_jobs (
  id TEXT PRIMARY KEY,
  parent_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  child_id TEXT NOT NULL REFERENCES children(id) ON DELETE CASCADE,
  job_key TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending', 'processing', 'completed', 'failed')),
  retry_count INTEGER NOT NULL DEFAULT 0,
  max_retries INTEGER NOT NULL DEFAULT 3,
  last_error TEXT,
  error_code TEXT,
  image_url TEXT,
  format TEXT NOT NULL DEFAULT 'jpeg',
  filename TEXT NOT NULL DEFAULT '',
  prompt_preview TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  started_at TEXT,
  completed_at TEXT,
  next_attempt_at TEXT,
  locked_until TEXT,
  UNIQUE(parent_id, child_id, job_key)
);
ALTER TABLE ai_generation_queue ADD COLUMN lease_token TEXT;
ALTER TABLE ai_cartoon_report_jobs ADD COLUMN lease_token TEXT;
ALTER TABLE ai_print_checklist_image_jobs ADD COLUMN lease_token TEXT;
ALTER TABLE ai_schedule_image_jobs ADD COLUMN lease_token TEXT;
