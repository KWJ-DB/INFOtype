-- The student and the parents talk on the site: text and photos.
CREATE TABLE IF NOT EXISTS public.chat_messages (
  id uuid PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  sender text NOT NULL CHECK (sender IN ('student', 'parent')),
  link_id uuid REFERENCES public.parent_links(id) ON DELETE SET NULL,
  body text NOT NULL DEFAULT '',
  photo_path text,
  created_at timestamptz NOT NULL DEFAULT now(),
  read_at timestamptz
);
CREATE INDEX IF NOT EXISTS chat_messages_user_idx ON public.chat_messages(user_id, created_at);
