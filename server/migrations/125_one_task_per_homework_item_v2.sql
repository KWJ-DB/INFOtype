-- One executable task per homework item; retries cannot create duplicate task rows.
CREATE UNIQUE INDEX IF NOT EXISTS task_items_v2_homework_item_unique_idx
  ON public.task_items_v2(user_id, homework_item_id)
  WHERE homework_item_id IS NOT NULL;
