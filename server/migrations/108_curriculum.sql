-- 나의 커리큘럼: a 1–3 year plan by subject and term (what to study alone, what the 학원 does)
CREATE TABLE IF NOT EXISTS curricula (
  user_id uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  data jsonb NOT NULL DEFAULT '{}'::jsonb,
  updated_at timestamptz NOT NULL DEFAULT now()
);
