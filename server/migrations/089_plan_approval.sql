-- Plans are hard to change: making or changing a repeating plan (반복 숙제, 반복 일정, 관리형 시간표, 학부모 링크)
-- waits for a parent's approval once a parent has claimed a link on their own device.
CREATE TABLE IF NOT EXISTS public.plan_requests (
  id uuid PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  method text NOT NULL,
  path text NOT NULL,
  body jsonb NOT NULL DEFAULT '{}'::jsonb,
  summary text NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected', 'cancelled', 'failed')),
  result text NOT NULL DEFAULT '',
  decided_by uuid REFERENCES public.parent_links(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  decided_at timestamptz
);
CREATE INDEX IF NOT EXISTS plan_requests_user ON public.plan_requests(user_id, status, created_at DESC);
-- the parent's devices that may approve (a secret kept in a cookie there, stored hashed)
ALTER TABLE public.parent_links ADD COLUMN IF NOT EXISTS approvers text[] NOT NULL DEFAULT '{}';
ALTER TABLE public.parent_links ADD COLUMN IF NOT EXISTS move_code text;
ALTER TABLE public.parent_links ADD COLUMN IF NOT EXISTS move_code_until timestamptz;

-- what was sent as a notification, also shown as a popup on the open site (student / parents)
CREATE TABLE IF NOT EXISTS public.notices (
  id uuid PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  audience text NOT NULL CHECK (audience IN ('student', 'parents')),
  title text NOT NULL,
  body text NOT NULL DEFAULT '',
  url text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS notices_user ON public.notices(user_id, audience, created_at DESC);
