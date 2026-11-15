-- Points per question for a workbook 회차 (empty: every question counts the same).
ALTER TABLE public.material_answer_keys ADD COLUMN IF NOT EXISTS points jsonb NOT NULL DEFAULT '[]'::jsonb;
