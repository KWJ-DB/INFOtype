-- 준비물 하나에 자료 여러 개: 자료(또는 L자파일)마다 따로 찍어서 챙긴다. 다 챙기면 준비물이 챙김이 된다.
create table if not exists public.supply_links (
  id uuid primary key,
  user_id uuid not null references public.users(id) on delete cascade,
  supply_id uuid not null references public.supplies(id) on delete cascade,
  material_id uuid references public.materials(id) on delete cascade,
  folder_id uuid references public.material_folders(id) on delete cascade,
  packed_date date,
  sort integer not null default 0
);
create index if not exists supply_links_supply on public.supply_links(supply_id);
insert into public.supply_links(id, user_id, supply_id, material_id, folder_id, sort)
  select gen_random_uuid(), s.user_id, s.id, s.material_id, s.folder_id, 0 from public.supplies s
  where (s.material_id is not null or s.folder_id is not null)
    and not exists (select 1 from public.supply_links l where l.supply_id = s.id);
