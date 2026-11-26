-- 단어장: a word book (e.g. a vocabulary book bought for school) split into Days, each word learnt by spaced repetition.
CREATE TABLE IF NOT EXISTS vocab_books (
  id uuid PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title text NOT NULL,
  daily_days integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS vocab_books_user ON vocab_books(user_id);
CREATE TABLE IF NOT EXISTS vocab_words (
  id uuid PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  book_id uuid NOT NULL REFERENCES vocab_books(id) ON DELETE CASCADE,
  day integer NOT NULL DEFAULT 1,
  no integer NOT NULL DEFAULT 0,
  word text NOT NULL,
  meaning text NOT NULL DEFAULT '',
  example text NOT NULL DEFAULT '',
  box integer NOT NULL DEFAULT 0,
  due date,
  seen integer NOT NULL DEFAULT 0,
  wrong integer NOT NULL DEFAULT 0,
  last_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS vocab_words_book_day ON vocab_words(book_id, day, no);
CREATE INDEX IF NOT EXISTS vocab_words_due ON vocab_words(user_id, due);
