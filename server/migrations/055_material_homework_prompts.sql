-- Remember that a book's homework prompt was handled for one academy class occurrence.
-- Existing tasks, books, accounts and study history are not modified.
CREATE TABLE IF NOT EXISTS public.material_homework_prompts (
  user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  material_id uuid NOT NULL REFERENCES public.materials(id) ON DELETE CASCADE,
  prompt_key text NOT NULL,
  completed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, material_id, prompt_key)
);
CREATE INDEX IF NOT EXISTS material_homework_prompts_user_recent_idx
  ON public.material_homework_prompts(user_id, completed_at DESC);
