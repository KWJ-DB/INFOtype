-- Book barcode labels can be printed in batches before the books are registered.
create table if not exists public.material_label_codes (
  id uuid primary key,
  user_id uuid not null references public.users(id) on delete cascade,
  code text not null,
  material_id uuid references public.materials(id) on delete set null,
  created_at timestamptz not null default now(),
  assigned_at timestamptz,
  unique(user_id, code)
);
create index if not exists material_label_codes_available
  on public.material_label_codes(user_id, created_at desc)
  where material_id is null;
