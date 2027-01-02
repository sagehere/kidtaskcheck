DROP TABLE IF EXISTS child_schedule_items;
DROP TABLE IF EXISTS child_schedule_slots;
DROP TABLE IF EXISTS ai_schedule_image_jobs;
ALTER TABLE parent_ai_service_settings DROP COLUMN schedule_image_prompt;

-- Existing companions get the same starter food as a first adoption.
UPDATE growth_profiles
SET state = json_set(state, '$.items.苹果', coalesce(json_extract(state, '$.items.苹果'), 0) + 3)
WHERE json_array_length(state, '$.pets') > 0;
