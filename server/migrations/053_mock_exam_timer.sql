ALTER TABLE public.mock_exam_records
  ADD COLUMN IF NOT EXISTS started_at timestamptz;
