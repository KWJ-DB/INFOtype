-- Which task a class's homework entry wrote (NULL for 숙제 없음), so the scan shows exactly that entry.
ALTER TABLE public.material_homework_prompts ADD COLUMN IF NOT EXISTS task_id uuid REFERENCES public.tasks(id) ON DELETE SET NULL;
ALTER TABLE public.material_homework_prompts ADD COLUMN IF NOT EXISTS no_homework boolean NOT NULL DEFAULT false;
