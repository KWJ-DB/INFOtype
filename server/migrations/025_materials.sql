-- 자료함: printouts and books, each with its own barcode code (P-0001, B-0001 …) to stick on it and scan later.
create table if not exists public.materials (
  id uuid primary key,
  user_id uuid not null references public.users(id) on delete cascade,
  kind text not null check (kind in ('print', 'book', 'other')),
  code text not null,
  title text not null,
  subject text not null default '',
  isbn text not null default '',
  author text not null default '',
  publisher text not null default '',
  cover_url text not null default '',
  received_on date,
  status text not null default 'new' check (status in ('new', 'doing', 'done', 'filed')),
  location text not null default '',
  pages_total integer,
  pages_done integer,
  lent_to text not null default '',
  note text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (user_id, code)
);
create index if not exists materials_user on public.materials(user_id, created_at desc);
