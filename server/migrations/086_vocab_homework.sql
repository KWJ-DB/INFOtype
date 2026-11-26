-- 단어장 as 반복 숙제, and the book's own structure (유의어 묶음, 반의어 짝, 혼동어, 파생어 가족).
ALTER TABLE public.vocab_books ADD COLUMN IF NOT EXISTS parts jsonb NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE public.vocab_words ADD COLUMN IF NOT EXISTS grp integer;
ALTER TABLE public.task_routines ADD COLUMN IF NOT EXISTS vocab_book_id uuid REFERENCES public.vocab_books(id) ON DELETE CASCADE;
ALTER TABLE public.tasks ADD COLUMN IF NOT EXISTS vocab_book_id uuid REFERENCES public.vocab_books(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS tasks_vocab_open ON public.tasks(user_id, vocab_book_id) WHERE vocab_book_id IS NOT NULL AND NOT completed;
