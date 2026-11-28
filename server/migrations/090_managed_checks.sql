-- 관리형 교시 check: for each ticked period, whether it was studied (sittings), how long the student was at the study
-- café, or that school took it; a missed period keeps the student's reason. One report a day for the parents.
CREATE TABLE IF NOT EXISTS public.managed_checks (
  user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  date date NOT NULL,
  period integer NOT NULL,
  start_time text NOT NULL,
  end_time text NOT NULL,
  studied integer NOT NULL DEFAULT 0,
  cafe integer NOT NULL DEFAULT 0,
  result text NOT NULL CHECK (result IN ('done', 'missed', 'school')),
  reason text NOT NULL DEFAULT '',
  reason_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, date, period)
);
CREATE TABLE IF NOT EXISTS public.daily_reports (
  user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  date date NOT NULL,
  sent_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, date)
);

-- A small plan change happens at once (the parents hear of it and may undo it); a big one waits for approval.
ALTER TABLE public.plan_requests ADD COLUMN IF NOT EXISTS before jsonb;
ALTER TABLE public.plan_requests DROP CONSTRAINT IF EXISTS plan_requests_status_check;
ALTER TABLE public.plan_requests ADD CONSTRAINT plan_requests_status_check CHECK (status IN ('pending', 'approved', 'rejected', 'cancelled', 'failed', 'applied', 'reverted'));

-- 키오스크 (the iPad at the study café; the phone is handed in): a sitting started there, ended there or when its time is up.
CREATE TABLE IF NOT EXISTS public.open_sittings (
  user_id uuid PRIMARY KEY REFERENCES public.users(id) ON DELETE CASCADE,
  task_id uuid REFERENCES public.tasks(id) ON DELETE SET NULL,
  subject text NOT NULL DEFAULT '',
  title text NOT NULL DEFAULT '',
  started_at timestamptz NOT NULL DEFAULT now(),
  until timestamptz
);
