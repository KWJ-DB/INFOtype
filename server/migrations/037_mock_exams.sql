create table if not exists public.mock_exam_records (
  id uuid primary key,
  user_id uuid not null references public.users(id) on delete cascade,
  title text not null,
  subject text not null default '',
  grade integer not null default 3,
  exam_year integer not null,
  exam_month integer not null default 0,
  source_url text not null default '',
  answer_key jsonb not null default '[]'::jsonb,
  answers jsonb not null default '[]'::jsonb,
  score numeric,
  scheduled_date date,
  completed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists mock_exam_records_user_recent on public.mock_exam_records(user_id, updated_at desc);
alter table public.mock_exam_records enable row level security;
