-- 반복 숙제: the weekdays its homework may be placed on (empty: any day before the next class)
ALTER TABLE public.task_routines ADD COLUMN IF NOT EXISTS place_days int[] NOT NULL DEFAULT '{}';
