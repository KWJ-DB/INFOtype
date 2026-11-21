-- A read-only link to my class timetable (any week), and the friends' links I keep.
ALTER TABLE public.users ADD COLUMN IF NOT EXISTS tt_share_token text UNIQUE;
CREATE TABLE IF NOT EXISTS public.tt_friends (
  id uuid PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  token text NOT NULL,
  name text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, token)
);
