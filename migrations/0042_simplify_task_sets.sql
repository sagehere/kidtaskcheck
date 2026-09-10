-- Task sets now use one natural cycle. Existing rows remain auditable; the
-- runtime converts active recurring rows on their next edit/activation.
-- SQLite accepts the new daily value without a table rebuild.
CREATE INDEX IF NOT EXISTS idx_task_sets_cycle ON task_sets(parent_id, window_type, is_active, deleted_at);
