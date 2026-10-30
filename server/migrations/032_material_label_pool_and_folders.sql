-- Reusable preprinted labels and subject-specific physical L-file folders.
-- Deleting an item/folder releases its reserved label back into the user's available pool.
create table if not exists public.material_folders (
  id uuid primary key,
  user_id uuid not null references public.users(id) on delete cascade,
  code text not null,
  name text not null,
  subject text not null default '',
  color text not null default 'blue' check (color in ('blue','red','orange','yellow','green','purple','gray')),
  location text not null default '',
  note text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (user_id, code)
);
create index if not exists material_folders_user on public.material_folders(user_id, subject, name);

create table if not exists public.material_label_codes (
  id uuid primary key,
  user_id uuid not null references public.users(id) on delete cascade,
  code text not null,
  assigned_material_id uuid references public.materials(id) on delete set null,
  assigned_folder_id uuid references public.material_folders(id) on delete set null,
  created_at timestamptz not null default now(),
  assigned_at timestamptz,
  unique (user_id, code),
  check (not (assigned_material_id is not null and assigned_folder_id is not null))
);
create index if not exists material_label_codes_available
  on public.material_label_codes(user_id, created_at)
  where assigned_material_id is null and assigned_folder_id is null;

create table if not exists public.material_folder_items (
  user_id uuid not null references public.users(id) on delete cascade,
  folder_id uuid not null references public.material_folders(id) on delete cascade,
  material_id uuid not null references public.materials(id) on delete cascade,
  pocket text not null default '',
  note text not null default '',
  sort integer not null default 0,
  created_at timestamptz not null default now(),
  primary key (folder_id, material_id)
);
create index if not exists material_folder_items_user on public.material_folder_items(user_id, folder_id, sort, created_at);
