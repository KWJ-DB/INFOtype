-- The planner keeps each task and free line on the row it was first written on.
ALTER TABLE public.daily_notes ADD COLUMN IF NOT EXISTS row_order jsonb NOT NULL DEFAULT '[]'::jsonb;
