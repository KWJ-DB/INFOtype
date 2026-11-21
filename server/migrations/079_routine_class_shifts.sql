-- A 학원 class that was cancelled (휴강) whose homework was moved on to the next class: done once per class.
CREATE TABLE IF NOT EXISTS public.routine_class_shifts (
  routine_id uuid NOT NULL REFERENCES public.task_routines(id) ON DELETE CASCADE,
  class_date date NOT NULL,
  next_date date NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (routine_id, class_date)
);
