-- A workbook's answer key, one row per 회차 (day / unit), and every OMR sheet marked against it.
create table if not exists public.material_answer_keys (
  id uuid primary key,
  user_id uuid not null references public.users(id) on delete cascade,
  material_id uuid not null references public.materials(id) on delete cascade,
  ord integer not null,
  chapter text not null default '',
  label text not null,
  answers jsonb not null default '[]'::jsonb,
  unique (material_id, ord)
);
create table if not exists public.material_answer_marks (
  id uuid primary key,
  user_id uuid not null references public.users(id) on delete cascade,
  material_id uuid not null references public.materials(id) on delete cascade,
  key_id uuid not null references public.material_answer_keys(id) on delete cascade,
  answers jsonb not null default '[]'::jsonb,
  correct integer not null default 0,
  total integer not null default 0,
  seconds integer not null default 0,
  created_at timestamptz not null default now()
);
create index if not exists material_answer_marks_key on public.material_answer_marks(key_id, created_at desc);
create index if not exists material_answer_marks_user on public.material_answer_marks(user_id, material_id, created_at desc);
