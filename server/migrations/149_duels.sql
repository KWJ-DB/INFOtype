-- 친구랑 겨루기: two students, each with their own 교시 timetable and 지정석; a checked 교시 not spent at the 지정석
-- (by 그린램프) is one 몬스터 owed to the other. Changing a timetable needs the other's 동의.
create table if not exists public.duels (
  id uuid primary key,
  a_user uuid not null references public.users(id) on delete cascade,
  b_user uuid references public.users(id) on delete cascade,
  invite_token text not null unique,
  status text not null default 'pending' check (status in ('pending','active','ended')),
  created_at timestamptz not null default now(),
  started_at timestamptz,
  ended_at timestamptz
);
create index if not exists duels_a on public.duels(a_user) where status <> 'ended';
create index if not exists duels_b on public.duels(b_user) where status <> 'ended';

-- each version of one side's timetable; judged with the version in force when the 교시 started
create table if not exists public.duel_plans (
  id uuid primary key,
  duel_id uuid not null references public.duels(id) on delete cascade,
  user_id uuid not null references public.users(id) on delete cascade,
  grid jsonb not null, -- {"1":[1,2,16],...}: weekday (0 = 일) → 교시 n (1 = 0교시 … 16 = 15교시)
  seat text not null,
  status text not null default 'pending' check (status in ('pending','active','rejected','cancelled','replaced')),
  created_at timestamptz not null default now(),
  valid_from timestamptz
);
create index if not exists duel_plans_side on public.duel_plans(duel_id, user_id, status);

create table if not exists public.duel_results (
  duel_id uuid not null references public.duels(id) on delete cascade,
  user_id uuid not null references public.users(id) on delete cascade,
  date date not null,
  n int not null,
  result text not null check (result in ('sat','missed')),
  seat_seen text not null default '',
  paid_at timestamptz,
  decided_at timestamptz not null default now(),
  primary key (duel_id, user_id, date, n)
);
alter table public.duels add column if not exists end_by uuid;
