-- Flexible multi-range homework: pages, question numbers, rounds and mixed custom units.
-- Existing single-range columns remain for backwards-compatible readers.
ALTER TABLE public.homework_items_v2
  ADD COLUMN IF NOT EXISTS ranges jsonb NOT NULL DEFAULT '[]'::jsonb;

ALTER TABLE public.homework_items_v2
  ADD CONSTRAINT homework_items_v2_ranges_array_check
  CHECK (jsonb_typeof(ranges) = 'array');

CREATE INDEX IF NOT EXISTS homework_items_v2_ranges_gin_idx
  ON public.homework_items_v2 USING gin(ranges jsonb_path_ops);
