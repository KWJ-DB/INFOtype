-- Track completion of disjoint ranges without collapsing them into one page interval.
ALTER TABLE public.homework_items_v2
  ADD COLUMN IF NOT EXISTS completed_ranges jsonb NOT NULL DEFAULT '[]'::jsonb;

ALTER TABLE public.homework_items_v2
  ADD CONSTRAINT homework_items_v2_completed_ranges_array_check
  CHECK (jsonb_typeof(completed_ranges) = 'array');
