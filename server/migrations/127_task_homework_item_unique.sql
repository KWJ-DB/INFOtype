-- One active task row represents one homework item. Retried/manual task creation
-- for an already materialized homework item must return that row, never duplicate it.
CREATE UNIQUE INDEX IF NOT EXISTS task_items_v2_homework_item_unique
  ON public.task_items_v2(user_id, homework_item_id)
  WHERE homework_item_id IS NOT NULL;
