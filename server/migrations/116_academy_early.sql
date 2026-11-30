-- 학원이 일찍 끝난 날: the class ends at that time on that day (the time after it is free for study).
CREATE TABLE IF NOT EXISTS public.academy_early (
  user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  date date NOT NULL,
  event_id uuid NOT NULL,
  ended_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, date, event_id)
);
