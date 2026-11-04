-- Keep deliberate deletions of routine homework from being regenerated.
-- Existing routines, tasks and user data remain untouched.
CREATE TABLE IF NOT EXISTS public.routine_task_skips (
  routine_id uuid NOT NULL REFERENCES public.task_routines(id) ON DELETE CASCADE,
  due_date date NOT NULL,
  material_key text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (routine_id, due_date, material_key)
);
