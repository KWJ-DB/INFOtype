-- L-shaped subject folders are first-class materials with a chosen print colour.
alter table public.materials drop constraint if exists materials_kind_check;
alter table public.materials add constraint materials_kind_check
  check (kind in ('print', 'book', 'other', 'folder'));
alter table public.materials add column if not exists folder_color text not null default '#8B9ACB';
