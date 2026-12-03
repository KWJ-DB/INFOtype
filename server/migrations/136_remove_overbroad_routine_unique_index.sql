-- The earlier uniqueness rule blocked legitimate split sittings and material-link updates.
-- Routine generation is now serialized with a per-user PostgreSQL advisory lock and checks
-- for an existing routine/day/item before inserting. Do not impose uniqueness on task rows:
-- split sittings intentionally share the same routine identity.
DROP INDEX IF EXISTS public.tasks_routine_day_item_active_uq;
