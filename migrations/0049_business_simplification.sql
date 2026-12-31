-- 0049: Business simplification & security hardening
-- 1. Add bonus_points to task_sets for immediate task points + full-set completion bonus.
ALTER TABLE task_sets ADD COLUMN bonus_points INTEGER NOT NULL DEFAULT 0;

-- 2. Finalize any legacy frozen ledger rows cleanly so point_ledger SUM(amount) remains exact.
UPDATE point_ledger
SET amount = CASE WHEN amount = 0 AND frozen_amount > 0 THEN -ABS(frozen_amount) ELSE amount END,
    effective_amount = CASE WHEN amount = 0 AND frozen_amount > 0 THEN -ABS(frozen_amount) ELSE effective_amount END,
    frozen_amount = 0,
    freeze_status = 'settled',
    settled_at = COALESCE(settled_at, CURRENT_TIMESTAMP)
WHERE freeze_status = 'frozen' AND revoked_at IS NULL AND remedied_at IS NULL;

UPDATE point_ledger
SET frozen_amount = 0,
    freeze_status = 'settled',
    settled_at = COALESCE(settled_at, CURRENT_TIMESTAMP)
WHERE freeze_status = 'frozen';

-- 3. Retire legacy round/custom task sets and archive pending manual decisions.
UPDATE task_sets
SET is_active = 0
WHERE settlement_mode = 'round' OR window_type = 'custom';

UPDATE task_set_settlements
SET status = 'forfeited',
    resolved_at = COALESCE(resolved_at, CURRENT_TIMESTAMP)
WHERE status = 'awaiting_decision';

-- 4. Recreate login_attempts without the same-millisecond UNIQUE constraint.
DROP TABLE IF EXISTS login_attempts;
CREATE TABLE login_attempts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  attempt_key TEXT NOT NULL,
  attempted_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_login_attempts_key_time ON login_attempts(attempt_key, attempted_at);
