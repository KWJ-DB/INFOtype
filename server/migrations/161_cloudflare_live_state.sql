-- A per-user change cursor lets stateless Cloudflare Worker isolates notify
-- other devices without relying on a process-local EventSource map.
CREATE TABLE IF NOT EXISTS public.user_live_state (
  user_id uuid PRIMARY KEY REFERENCES public.users(id) ON DELETE CASCADE,
  sequence bigint NOT NULL DEFAULT 0,
  changed_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.user_live_state ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.user_live_state FROM anon, authenticated;
