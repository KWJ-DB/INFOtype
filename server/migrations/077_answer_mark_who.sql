-- Whose sheet a graded 회차 was: the name marked on the book's answer sheet (NULL: the account owner).
ALTER TABLE public.material_answer_marks ADD COLUMN IF NOT EXISTS who text CHECK (who IS NULL OR char_length(who) BETWEEN 1 AND 20);
CREATE INDEX IF NOT EXISTS material_answer_marks_who ON public.material_answer_marks(material_id, who);
