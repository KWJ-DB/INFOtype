-- 시험지 by subject, so a subject's notes add up over time
alter table public.quizzes add column if not exists subject text not null default '';
update public.quizzes set subject = coalesce(body->>'subject', '') where subject = '';
create index if not exists quizzes_subject on public.quizzes(user_id, subject);
