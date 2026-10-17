-- INFOtype v2.1 (student tools): study timer sessions, D-days, wrong-answer notes
-- and flashcards with spaced review, recurring tasks with checklists, daily
-- reflections, quick links.

-- Study time (열품타-style subject stopwatch / pomodoro) ---------------------
create table if not exists public.study_sessions (
  id uuid primary key,
  user_id uuid not null references public.users(id) on delete cascade,
  subject text not null default '',
  task_id uuid references public.tasks(id) on delete set null,
  started_at timestamptz not null,
  ended_at timestamptz not null,
  minutes integer not null check (minutes between 1 and 720),
  date date not null,
  mode text not null default 'stopwatch' check (mode in ('stopwatch', 'pomodoro', 'manual')),
  created_at timestamptz not null default now()
);
create index if not exists study_sessions_user_date on public.study_sessions(user_id, date desc);

-- D-days (수능, 시험, 대회 …) --------------------------------------------------
create table if not exists public.ddays (
  id uuid primary key,
  user_id uuid not null references public.users(id) on delete cascade,
  title text not null,
  date date not null,
  pinned boolean not null default false,
  created_at timestamptz not null default now()
);
create index if not exists ddays_user_date on public.ddays(user_id, date);

-- Review items: wrong-answer notes and flashcards, with spaced repetition ------
create table if not exists public.review_items (
  id uuid primary key,
  user_id uuid not null references public.users(id) on delete cascade,
  kind text not null check (kind in ('wrong', 'card')),
  subject text not null default '',
  unit text not null default '',
  deck text not null default '',
  front text not null default '',
  back text not null default '',
  my_answer text not null default '',
  reason text not null default '',
  source text not null default '',
  image_file_id uuid references public.files(id) on delete set null,
  stage integer not null default 0,
  next_review date not null default current_date,
  last_reviewed date,
  review_count integer not null default 0,
  mastered boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists review_items_due on public.review_items(user_id, mastered, next_review);

-- Tasks: repeat rule and checklist ---------------------------------------------
alter table public.tasks add column if not exists recurrence text check (recurrence in ('daily', 'weekdays', 'weekly', 'monthly'));
alter table public.tasks add column if not exists subtasks jsonb not null default '[]'::jsonb;

-- One reflection per day (하루 마무리) -------------------------------------------
create table if not exists public.daily_notes (
  user_id uuid not null references public.users(id) on delete cascade,
  date date not null,
  mood smallint check (mood between 1 and 5),
  reflection text not null default '',
  updated_at timestamptz not null default now(),
  primary key (user_id, date)
);

-- Quick links --------------------------------------------------------------------
create table if not exists public.quick_links (
  id uuid primary key,
  user_id uuid not null references public.users(id) on delete cascade,
  title text not null,
  url text not null,
  sort integer not null default 0,
  created_at timestamptz not null default now()
);

do $$ declare t text; begin
  foreach t in array array['study_sessions','ddays','review_items','daily_notes','quick_links'] loop
    execute format('alter table public.%I enable row level security', t);
  end loop;
end $$;
