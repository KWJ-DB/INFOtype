-- Apple Calendar events already copied into the site, so a copy the user changed or deleted is not brought back.
create table if not exists public.imported_events (
  user_id uuid not null references public.users(id) on delete cascade,
  key text not null,
  created_at timestamptz not null default now(),
  primary key (user_id, key)
);
