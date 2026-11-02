-- 반복 숙제: a book whose linked task was finished by scanning becomes homework; the next one is entered by scanning it again.
create table if not exists public.homework_series (
  id uuid primary key,
  user_id uuid not null references public.users(id) on delete cascade,
  material_id uuid not null references public.materials(id) on delete cascade,
  page_to int,
  count int not null default 0,
  last_title text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (user_id, material_id)
);
