-- 그린램프 seat looks (그린벨 page): when a seat appeared or went, and which one
CREATE TABLE IF NOT EXISTS greenlamp_seats (
  id uuid PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  at timestamptz NOT NULL DEFAULT now(),
  room text NOT NULL DEFAULT '',
  seat text NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS greenlamp_seats_user_at ON greenlamp_seats(user_id, at DESC);
ALTER TABLE greenlamp_seats ENABLE ROW LEVEL SECURITY;
