-- Explicit page/round ranges for existing tasks linked to a book.
alter table public.tasks add column if not exists material_page_from integer;
alter table public.tasks add column if not exists material_page_to integer;
alter table public.tasks drop constraint if exists tasks_material_page_range_check;
alter table public.tasks add constraint tasks_material_page_range_check
  check (
    (material_page_from is null and material_page_to is null)
    or
    (material_page_from is not null and material_page_to is not null
      and material_page_from >= 0 and material_page_to >= material_page_from
      and material_page_to <= 5000)
  );
