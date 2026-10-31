-- Track each checkout/return without overwriting the material catalog record.
-- Existing materials.lent_to values are retained for compatibility and are not migrated or cleared.
create table if not exists public.material_loans (
  id uuid primary key,
  user_id uuid not null references public.users(id) on delete cascade,
  material_id uuid not null references public.materials(id) on delete cascade,
  borrower text not null,
  lent_at timestamptz not null default now(),
  due_at date,
  returned_at timestamptz,
  note text not null default '',
  created_at timestamptz not null default now()
);
create index if not exists material_loans_history
  on public.material_loans(user_id, material_id, lent_at desc);
create unique index if not exists material_loans_one_active
  on public.material_loans(user_id, material_id)
  where returned_at is null;
