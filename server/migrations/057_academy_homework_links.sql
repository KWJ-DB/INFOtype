-- A user explicitly chooses which recurring homework routine belongs to each academy event.
-- No existing task, account, or material data is rewritten.
CREATE TABLE IF NOT EXISTS academy_homework_links (
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  academy_event_id uuid NOT NULL REFERENCES recurring_events(id) ON DELETE CASCADE,
  routine_id uuid NOT NULL REFERENCES task_routines(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, academy_event_id)
);
CREATE INDEX IF NOT EXISTS academy_homework_links_routine_idx
  ON academy_homework_links(user_id, routine_id);
