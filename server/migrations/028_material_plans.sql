-- 자료함 plans: a target date (the pages left are spread over the days until then), 회독 (passes through a book),
-- a note per sitting, and 단원 (chapters) to tick off.
alter table public.materials add column if not exists target_date date;
alter table public.materials add column if not exists pass_no integer not null default 1;
alter table public.material_sessions add column if not exists pass_no integer not null default 1;
alter table public.material_sessions add column if not exists note text not null default '';

create table if not exists public.material_units (
  id uuid primary key,
  user_id uuid not null references public.users(id) on delete cascade,
  material_id uuid not null references public.materials(id) on delete cascade,
  title text not null,
  sort integer not null default 0,
  done boolean not null default false,
  done_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists material_units_material on public.material_units(material_id, sort);
