-- 반복 숙제: the same homework on fixed weekdays; each day's task is made ahead and placed into that day's free time.
create table if not exists public.task_routines (
  id uuid primary key,
  user_id uuid not null references public.users(id) on delete cascade,
  title text not null,
  weekdays smallint[] not null,
  duration_minutes integer not null default 30 check (duration_minutes between 5 and 600),
  category text not null default '숙제',
  created_at timestamptz not null default now()
);
create index if not exists task_routines_user on public.task_routines(user_id);
-- Which days a routine already made its task for (so a deleted task is not made again).
create table if not exists public.routine_runs (
  routine_id uuid not null references public.task_routines(id) on delete cascade,
  date date not null,
  primary key (routine_id, date)
);
alter table public.tasks add column if not exists routine_id uuid references public.task_routines(id) on delete set null;
