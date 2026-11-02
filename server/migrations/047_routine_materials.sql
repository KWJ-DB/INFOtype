-- A 반복 숙제 can cover several books: each day gets one task per book.
alter table public.task_routines add column if not exists material_ids uuid[] not null default '{}';
update public.task_routines set material_ids = array[material_id] where material_id is not null and material_ids = '{}';
