CREATE TABLE IF NOT EXISTS public.animation_events (
  id bigserial PRIMARY KEY,
  event_key uuid NOT NULL UNIQUE,
  user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  title text NOT NULL DEFAULT '',
  kind text NOT NULL CHECK (kind IN ('start','done','pack','homework','submit')),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS animation_events_user_id_id_idx ON public.animation_events(user_id, id);
