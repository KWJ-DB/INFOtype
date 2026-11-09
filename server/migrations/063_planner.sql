-- Daily study planner: today's goal, Big 3, planned time blocks (10-minute grid) and per-task marks
-- (half done / not done) on the day's note.
ALTER TABLE public.daily_notes ADD COLUMN IF NOT EXISTS goal text NOT NULL DEFAULT '';
ALTER TABLE public.daily_notes ADD COLUMN IF NOT EXISTS plan jsonb NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE public.daily_notes ADD COLUMN IF NOT EXISTS big3 jsonb NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE public.daily_notes ADD COLUMN IF NOT EXISTS marks jsonb NOT NULL DEFAULT '{}'::jsonb;
-- Handwriting (Apple Pencil strokes per page) and the free to-do lines (typed text optional, mark per line).
ALTER TABLE public.daily_notes ADD COLUMN IF NOT EXISTS ink jsonb NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE public.daily_notes ADD COLUMN IF NOT EXISTS lines jsonb NOT NULL DEFAULT '[]'::jsonb;
