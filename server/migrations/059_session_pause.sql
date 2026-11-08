ALTER TABLE public.material_sessions ADD COLUMN IF NOT EXISTS paused_at timestamptz;
ALTER TABLE public.material_sessions ADD COLUMN IF NOT EXISTS paused_seconds integer NOT NULL DEFAULT 0;
