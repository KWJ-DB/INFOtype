-- Estimated duration is stored per homework item, not per book/assignment.
ALTER TABLE public.homework_items_v2
  ADD COLUMN IF NOT EXISTS duration_minutes integer NOT NULL DEFAULT 30
  CHECK (duration_minutes BETWEEN 1 AND 1440);
