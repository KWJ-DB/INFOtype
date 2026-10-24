-- 준비물: things to bring, tied to a subject (shown the day before that class) or to one date.
create table if not exists public.supplies (
  id uuid primary key,
  user_id uuid not null references public.users(id) on delete cascade,
  title text not null,
  subject text not null default '',
  date date,
  packed_date date,
  created_at timestamptz not null default now()
);
create index if not exists supplies_user on public.supplies(user_id);

-- 습관: small daily habits with a streak.
create table if not exists public.habits (
  id uuid primary key,
  user_id uuid not null references public.users(id) on delete cascade,
  title text not null,
  created_at timestamptz not null default now()
);
create index if not exists habits_user on public.habits(user_id);
create table if not exists public.habit_logs (
  habit_id uuid not null references public.habits(id) on delete cascade,
  date date not null,
  primary key (habit_id, date)
);
