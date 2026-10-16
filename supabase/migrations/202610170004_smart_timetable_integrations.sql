-- INFOtype smart timetable and integration storage additions.
-- Apply after 202610170002_postgres_runtime.sql and 202610170003_passkey_only_registration.sql.
-- Safe to re-run.
alter table public.files add column if not exists google_drive_file_id text;

create table if not exists public.recurring_events (
  id uuid primary key,
  user_id uuid not null references public.users(id) on delete cascade,
  title text not null,
  category text not null default '학원',
  weekday integer not null check (weekday between 0 and 6),
  start_time text not null,
  end_time text not null,
  location text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (start_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  check (end_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  check (start_time < end_time)
);

create index if not exists recurring_events_user_weekday_idx
  on public.recurring_events(user_id, weekday, start_time);
