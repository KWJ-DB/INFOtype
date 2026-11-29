-- The kiosk iPad, once set up with a passkey, saves without asking again (its own token).
CREATE TABLE IF NOT EXISTS public.kiosk_devices (
  id uuid PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  token_hash text NOT NULL UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_at timestamptz NOT NULL DEFAULT now()
);
-- 자리 착석 / 자리 비움 seen by the kiosk (the student's own face), why they were away, and 학원 ended early.
CREATE TABLE IF NOT EXISTS public.kiosk_seat (
  id uuid PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('seated', 'away', 'academy')),
  at timestamptz NOT NULL DEFAULT now(),
  reason text NOT NULL DEFAULT '',
  detail text NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS kiosk_seat_user_idx ON public.kiosk_seat(user_id, at);
