-- Store a free-form book assignment scope separately from numeric page bounds.
-- Existing tasks and their links/progress remain unchanged.
ALTER TABLE public.tasks
  ADD COLUMN IF NOT EXISTS material_range text NOT NULL DEFAULT '';
