-- Track paused time for the cross-device live study timer without changing study history.
ALTER TABLE public.open_sittings
  ADD COLUMN IF NOT EXISTS paused_at timestamptz,
  ADD COLUMN IF NOT EXISTS paused_seconds integer NOT NULL DEFAULT 0;
