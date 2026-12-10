-- 모의고사 기록: the numbers got wrong, entered by hand (when there is no OMR sheet or answer key)
alter table public.mock_exam_records add column if not exists wrong jsonb not null default '[]'::jsonb;
