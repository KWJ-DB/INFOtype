-- Subject-based physical L-files / binders / material collections.
create table if not exists public.material_folders (
  id uuid primary key,
  user_id uuid not null references public.users(id) on delete cascade,
  title text not null,
  subject text not null default '',
  kind text not null default 'lfile' check (kind in ('lfile', 'binder', 'collection')),
  color text not null default '#7c83d6',
  emoji text not null default '📁',
  location text not null default '',
  note text not null default '',
  sort integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists material_folders_user on public.material_folders(user_id, sort, created_at);

alter table public.materials add column if not exists folder_id uuid references public.material_folders(id) on delete set null;
create index if not exists materials_folder on public.materials(folder_id, created_at desc) where folder_id is not null;

-- Random book labels printed in advance. A code stays available until a book is registered with it.
create table if not exists public.material_label_codes (
  id uuid primary key,
  user_id uuid not null references public.users(id) on delete cascade,
  code text not null,
  material_id uuid references public.materials(id) on delete set null,
  created_at timestamptz not null default now(),
  consumed_at timestamptz,
  unique(user_id, code)
);
create index if not exists material_label_codes_available
  on public.material_label_codes(user_id, created_at desc)
  where consumed_at is null;
