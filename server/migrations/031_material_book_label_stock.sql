-- Pre-generated, unassigned book labels. A printed random code can be attached to any physical book later.
create table if not exists public.material_book_labels (
  id uuid primary key,
  user_id uuid not null references public.users(id) on delete cascade,
  code text not null,
  material_id uuid references public.materials(id) on delete set null,
  created_at timestamptz not null default now(),
  unique (user_id, code),
  unique (material_id)
);
create index if not exists material_book_labels_unassigned
  on public.material_book_labels(user_id, created_at desc)
  where material_id is null;
