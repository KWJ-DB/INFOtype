-- A word book read again (better reading of the same PDF) updates the books already brought in: `version` says which
-- reading a book has, `edited` keeps the words the student fixed by hand.
ALTER TABLE public.vocab_books ADD COLUMN IF NOT EXISTS version integer NOT NULL DEFAULT 0;
ALTER TABLE public.vocab_words ADD COLUMN IF NOT EXISTS edited boolean NOT NULL DEFAULT false;
