-- Link generated homework items to materials and the academy occurrence they belong to.
ALTER TABLE public.homework_items_v2
  ADD COLUMN IF NOT EXISTS material_id uuid REFERENCES public.materials(id) ON DELETE SET NULL;

ALTER TABLE public.homework_assignments_v2
  ADD COLUMN IF NOT EXISTS academy_schedule_occurrence_id uuid REFERENCES public.schedule_occurrences_v2(id) ON DELETE SET NULL;

ALTER TABLE public.task_items_v2
  ADD COLUMN IF NOT EXISTS homework_item_id uuid REFERENCES public.homework_items_v2(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS task_items_v2_homework_item_idx
  ON public.task_items_v2(user_id, homework_item_id)
  WHERE homework_item_id IS NOT NULL;
