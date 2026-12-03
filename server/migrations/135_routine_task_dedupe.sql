-- Prevent concurrent legacy routine generation from creating duplicate active tasks.
-- Duplicate open rows are soft-dropped before the unique index is installed.
CREATE UNIQUE INDEX IF NOT EXISTS tasks_routine_day_item_active_uq
ON public.tasks (user_id, routine_id, due_date, material_id, routine_item)
NULLS NOT DISTINCT
WHERE routine_id IS NOT NULL AND NOT completed AND NOT dropped;
