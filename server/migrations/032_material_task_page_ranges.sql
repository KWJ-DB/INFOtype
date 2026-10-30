-- Page/round ranges assigned to existing tasks that belong to a book.
alter table public.tasks add column if not exists material_page_from integer;
alter table public.tasks add column if not exists material_page_to integer;

do $$
begin
  if not exists (
    select 1 from pg_constraint where conname = 'tasks_material_page_range_valid'
  ) then
    alter table public.tasks
      add constraint tasks_material_page_range_valid
      check (
        (material_page_from is null or material_page_from between 0 and 5000)
        and (material_page_to is null or material_page_to between 0 and 5000)
        and (material_page_from is null or material_page_to is null or material_page_to >= material_page_from)
      );
  end if;
end $$;
