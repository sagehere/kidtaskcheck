ALTER TABLE reward_redemptions ADD COLUMN charged_points INTEGER;
UPDATE reward_redemptions SET charged_points = (
  SELECT -SUM(amount) FROM point_ledger
  WHERE source_type='reward' AND source_id=reward_redemptions.id
    AND parent_id=reward_redemptions.parent_id AND child_id=reward_redemptions.child_id
) WHERE charged_points IS NULL;
CREATE TABLE IF NOT EXISTS task_required_settlement_progress (
  task_id TEXT NOT NULL REFERENCES tasks(id),
  child_id TEXT NOT NULL REFERENCES children(id),
  parent_id TEXT NOT NULL REFERENCES users(id),
  rule_updated_at TEXT NOT NULL,
  next_period_at TEXT NOT NULL,
  PRIMARY KEY(task_id, child_id)
);
