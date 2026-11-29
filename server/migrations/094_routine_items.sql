-- One 학원's repeating homework can hold several homeworks by name (not books), each with its own time.
ALTER TABLE public.task_routines ADD COLUMN IF NOT EXISTS items jsonb NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE public.tasks ADD COLUMN IF NOT EXISTS routine_item text;
