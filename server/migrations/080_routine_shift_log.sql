-- What a 휴강 shift did (tasks moved, days skipped), so taking the 휴강 back can undo it.
ALTER TABLE public.routine_class_shifts ADD COLUMN IF NOT EXISTS log jsonb NOT NULL DEFAULT '{"moves":[],"skips":[]}'::jsonb;
