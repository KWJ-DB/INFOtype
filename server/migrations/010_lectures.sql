-- Lectures watched at an academy (YouTube links), kept to rewatch later. Viewing them asks for the passkey.
create table if not exists public.lectures (
  id uuid primary key,
  user_id uuid not null references public.users(id) on delete cascade,
  title text not null default '',
  url text not null,
  academy text not null default '',
  subject text not null default '',
  lecture_date date,
  note text not null default '',
  watched boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists lectures_user_date on public.lectures(user_id, lecture_date desc nulls last, created_at desc);
