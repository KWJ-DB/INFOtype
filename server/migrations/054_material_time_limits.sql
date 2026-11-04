ALTER TABLE public.materials
  ADD COLUMN IF NOT EXISTS time_limit_minutes integer
  CHECK (time_limit_minutes IS NULL OR time_limit_minutes BETWEEN 1 AND 600);

ALTER TABLE public.material_sessions
  ADD COLUMN IF NOT EXISTS time_limit_minutes integer
  CHECK (time_limit_minutes IS NULL OR time_limit_minutes BETWEEN 1 AND 600);
