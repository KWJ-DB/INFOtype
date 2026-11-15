-- A mock exam registered by hand can set its own time (사설 모의고사 are not always the official length).
ALTER TABLE public.mock_exam_records
  ADD COLUMN IF NOT EXISTS time_limit_minutes integer
  CHECK (time_limit_minutes IS NULL OR time_limit_minutes BETWEEN 1 AND 600);
