-- Cloudflare Worker isolates are stateless: share short-lived camera pairing
-- messages and per-user change cursors through the existing Supabase PostgreSQL DB.
CREATE TABLE IF NOT EXISTS public.home_camera_rooms (
  room_id text PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  join_code text NOT NULL UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_activity timestamptz NOT NULL DEFAULT now(),
  sequence integer NOT NULL DEFAULT 0,
  camera_joined boolean NOT NULL DEFAULT false,
  CONSTRAINT home_camera_room_id_length CHECK (length(room_id) BETWEEN 20 AND 80),
  CONSTRAINT home_camera_join_code_format CHECK (join_code ~ '^[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{8}$')
);
CREATE INDEX IF NOT EXISTS home_camera_rooms_user_idx ON public.home_camera_rooms(user_id);
CREATE INDEX IF NOT EXISTS home_camera_rooms_expiry_idx ON public.home_camera_rooms(last_activity, created_at);

CREATE TABLE IF NOT EXISTS public.home_camera_messages (
  room_id text NOT NULL REFERENCES public.home_camera_rooms(room_id) ON DELETE CASCADE,
  id integer NOT NULL,
  side text NOT NULL CHECK (side IN ('station', 'camera')),
  type text NOT NULL CHECK (type IN ('offer', 'answer')),
  payload jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (room_id, id)
);

CREATE TABLE IF NOT EXISTS public.user_live_state (
  user_id uuid PRIMARY KEY REFERENCES public.users(id) ON DELETE CASCADE,
  sequence bigint NOT NULL DEFAULT 0,
  changed_at timestamptz NOT NULL DEFAULT now()
);

-- These tables are API-internal and are not exposed to public Supabase Data API roles.
ALTER TABLE public.home_camera_rooms ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.home_camera_messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.user_live_state ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.home_camera_rooms, public.home_camera_messages, public.user_live_state FROM anon, authenticated;
