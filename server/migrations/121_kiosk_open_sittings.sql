-- The active kiosk study timer uses one row per user. Some production databases
-- predate this table because earlier migration history did not include its creation.
-- Add it safely without changing any existing study or task history.
CREATE TABLE IF NOT EXISTS public.open_sittings (
  user_id uuid PRIMARY KEY REFERENCES public.users(id) ON DELETE CASCADE,
  task_id uuid REFERENCES public.tasks(id) ON DELETE SET NULL,
  subject text NOT NULL DEFAULT '',
  title text NOT NULL DEFAULT '',
  started_at timestamptz NOT NULL DEFAULT now(),
  until timestamptz
);
CREATE INDEX IF NOT EXISTS open_sittings_until_idx
  ON public.open_sittings(until)
  WHERE until IS NOT NULL;
