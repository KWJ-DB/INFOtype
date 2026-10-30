-- A task can cover an explicit page/round range in a book or study packet.
ALTER TABLE public.tasks
  ADD COLUMN IF NOT EXISTS material_page_from integer,
  ADD COLUMN IF NOT EXISTS material_page_to integer;
ALTER TABLE public.tasks
  DROP CONSTRAINT IF EXISTS tasks_material_page_range_check;
ALTER TABLE public.tasks
  ADD CONSTRAINT tasks_material_page_range_check
  CHECK (
    (material_page_from IS NULL OR material_page_from >= 0)
    AND (material_page_to IS NULL OR material_page_to >= 0)
    AND (material_page_from IS NULL OR material_page_to IS NULL OR material_page_to >= material_page_from)
  );
