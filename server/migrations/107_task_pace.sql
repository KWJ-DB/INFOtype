-- 반복 숙제 time learned from how long it really took (shorter when done early, longer when it ran over)
CREATE TABLE IF NOT EXISTS task_pace_log (
  id uuid PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  routine_id uuid,
  title text NOT NULL DEFAULT '',
  from_min int NOT NULL,
  to_min int NOT NULL,
  reason text NOT NULL DEFAULT '',
  at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS task_pace_log_user ON task_pace_log(user_id, at DESC);
