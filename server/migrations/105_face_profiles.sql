-- 키오스크 얼굴: the numbers of the student's face (not photos), kept on the account so any kiosk uses them at once.
CREATE TABLE IF NOT EXISTS public.face_profiles (
  user_id uuid PRIMARY KEY REFERENCES public.users(id) ON DELETE CASCADE,
  descriptors jsonb NOT NULL DEFAULT '[]'::jsonb,
  updated_at timestamptz NOT NULL DEFAULT now()
);
