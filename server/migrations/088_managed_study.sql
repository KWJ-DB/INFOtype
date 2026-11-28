-- 관리형 공부: what happened at each planned time (kept even when the task moves or goes), homework order,
-- study café visits worked out from 그린램프, a read-only page for parents, and web push for both.
CREATE TABLE IF NOT EXISTS public.task_checks (
  id uuid PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  task_id uuid REFERENCES public.tasks(id) ON DELETE SET NULL,
  title text NOT NULL,
  date date NOT NULL,
  start_time text,
  end_time text,
  result text NOT NULL CHECK (result IN ('done', 'missed', 'moved', 'late')),
  note text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS task_checks_user_date ON public.task_checks(user_id, date);
CREATE UNIQUE INDEX IF NOT EXISTS task_checks_once ON public.task_checks(task_id, date, COALESCE(start_time, ''), result) WHERE task_id IS NOT NULL;

ALTER TABLE public.tasks ADD COLUMN IF NOT EXISTS after_ids uuid[] NOT NULL DEFAULT '{}';
ALTER TABLE public.tasks ADD COLUMN IF NOT EXISTS notified_at timestamptz;
ALTER TABLE public.task_routines ADD COLUMN IF NOT EXISTS after_routine_ids uuid[] NOT NULL DEFAULT '{}';

CREATE TABLE IF NOT EXISTS public.cafe_visits (
  id uuid PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  date date NOT NULL,
  entered_at timestamptz NOT NULL,
  left_at timestamptz NOT NULL,
  minutes integer NOT NULL,
  -- how far off the times can be (half the time between the two looks that saw the total grow)
  error_minutes integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS cafe_visits_user_date ON public.cafe_visits(user_id, date);

CREATE TABLE IF NOT EXISTS public.parent_links (
  id uuid PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  token text NOT NULL UNIQUE,
  name text NOT NULL DEFAULT '학부모',
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.push_subscriptions (
  id uuid PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  parent_link_id uuid REFERENCES public.parent_links(id) ON DELETE CASCADE,
  endpoint text NOT NULL UNIQUE,
  keys jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.app_secrets (
  key text PRIMARY KEY,
  value jsonb NOT NULL
);
