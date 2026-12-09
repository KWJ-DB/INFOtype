-- 개념 응용 시험지: made from photos of the student's notes, kept to print again
create table if not exists public.quizzes (
  id uuid primary key,
  user_id uuid not null references public.users(id) on delete cascade,
  title text not null,
  body jsonb not null,
  created_at timestamptz not null default now()
);
create index if not exists quizzes_user on public.quizzes(user_id, created_at desc);
