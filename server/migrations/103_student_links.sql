-- 학생 앱 by its own secret address (like the parents'): opening it signs this device in, and saves need no passkey.
CREATE TABLE IF NOT EXISTS public.student_links (
  user_id uuid PRIMARY KEY REFERENCES public.users(id) ON DELETE CASCADE,
  token text NOT NULL UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now()
);
