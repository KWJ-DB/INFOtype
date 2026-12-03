-- Shared latest kiosk camera frame for the parent live-view.
CREATE TABLE IF NOT EXISTS public.kiosk_camera_watch (
  user_id uuid PRIMARY KEY REFERENCES public.users(id) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL,
  by_name text NOT NULL DEFAULT '',
  frame bytea,
  frame_at timestamptz
);
CREATE INDEX IF NOT EXISTS kiosk_camera_watch_expiry_idx ON public.kiosk_camera_watch(expires_at);
