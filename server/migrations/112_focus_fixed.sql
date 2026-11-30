-- 집중도: asked when a task (or a book's sitting) ends, to find the hours focus goes best.
CREATE TABLE IF NOT EXISTS public.task_focus (
  id bigserial PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  task_id uuid,
  title text NOT NULL DEFAULT '',
  started_at timestamptz NOT NULL,
  ended_at timestamptz NOT NULL DEFAULT now(),
  rating smallint NOT NULL CHECK (rating BETWEEN 1 AND 5),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS task_focus_user_idx ON public.task_focus(user_id, ended_at DESC);

-- 시간 고정: a task kept at its time (다시 배치 never moves it). Repeating homework given a time in its plan is fixed.
ALTER TABLE public.tasks ADD COLUMN IF NOT EXISTS fixed boolean NOT NULL DEFAULT false;
UPDATE public.tasks t SET fixed = true
  FROM public.task_routines r
 WHERE t.routine_id = r.id AND NOT t.completed AND t.start_time IS NOT NULL
   AND (r.start_time IS NOT NULL OR (r.start_times IS NOT NULL AND r.start_times::text <> '{}'));
