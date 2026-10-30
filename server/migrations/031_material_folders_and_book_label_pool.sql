-- Expand the personal materials catalog: subject-coloured L-files and reusable preprinted book labels.
ALTER TABLE public.materials
  ADD COLUMN IF NOT EXISTS color text NOT NULL DEFAULT '#8AA6D9',
  ADD COLUMN IF NOT EXISTS folder_id uuid REFERENCES public.materials(id) ON DELETE SET NULL;

ALTER TABLE public.materials DROP CONSTRAINT IF EXISTS materials_kind_check;
ALTER TABLE public.materials
  ADD CONSTRAINT materials_kind_check CHECK (kind IN ('print', 'book', 'other', 'folder', 'packet'));

CREATE INDEX IF NOT EXISTS materials_folder ON public.materials(user_id, folder_id) WHERE folder_id IS NOT NULL;

-- Preprinted random book labels are reserved to the account and assigned only when a book is registered.
-- Deleting a book deliberately does not make its physical label available again.
CREATE TABLE IF NOT EXISTS public.material_label_codes (
  id uuid PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  kind text NOT NULL DEFAULT 'book' CHECK (kind = 'book'),
  code text NOT NULL,
  state text NOT NULL DEFAULT 'available' CHECK (state IN ('available', 'assigned')),
  material_id uuid REFERENCES public.materials(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  assigned_at timestamptz,
  UNIQUE (user_id, code)
);
CREATE INDEX IF NOT EXISTS material_label_codes_available
  ON public.material_label_codes(user_id, created_at DESC) WHERE state='available';
