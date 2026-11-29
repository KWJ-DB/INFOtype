-- The kiosk iPad stays at the study café: a face in front of it is the student being there.
CREATE TABLE IF NOT EXISTS public.kiosk_seen (
  id bigserial PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  started_at timestamptz NOT NULL,
  last_at timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS kiosk_seen_user_idx ON public.kiosk_seen(user_id, last_at);
