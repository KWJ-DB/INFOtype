-- Allow a task to be linked to multiple books in the materials library.
-- Keep material_id as the legacy/primary link for existing progress tracking.
ALTER TABLE public.tasks
  ADD COLUMN IF NOT EXISTS material_ids uuid[] NOT NULL DEFAULT '{}';

UPDATE public.tasks
SET material_ids = ARRAY[material_id]::uuid[]
WHERE material_id IS NOT NULL
  AND COALESCE(array_length(material_ids, 1), 0) = 0;
