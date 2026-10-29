-- Working on a book or printout always starts by scanning its barcode: each sitting is logged with where it began and ended.
create table if not exists public.material_sessions (
  id uuid primary key,
  user_id uuid not null references public.users(id) on delete cascade,
  material_id uuid not null references public.materials(id) on delete cascade,
  started_at timestamptz not null default now(),
  ended_at timestamptz,
  page_from integer,
  page_to integer,
  minutes integer
);
create index if not exists material_sessions_user on public.material_sessions(user_id, started_at desc);
create index if not exists material_sessions_material on public.material_sessions(material_id, started_at desc);
