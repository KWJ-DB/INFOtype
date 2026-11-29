-- 반복 숙제 times set by the student: a start time (or none: put into free time), and per weekday its own start
-- time and length.
ALTER TABLE public.task_routines ADD COLUMN IF NOT EXISTS start_time text;
ALTER TABLE public.task_routines ADD COLUMN IF NOT EXISTS start_times jsonb NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE public.task_routines ADD COLUMN IF NOT EXISTS day_minutes jsonb NOT NULL DEFAULT '{}'::jsonb;
