-- One 학원 can give several homeworks that take different times: each book of a 반복 숙제 may have its own minutes.
ALTER TABLE public.task_routines ADD COLUMN IF NOT EXISTS book_minutes jsonb NOT NULL DEFAULT '{}'::jsonb;
